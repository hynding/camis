import type { GeneratedFile } from "@camis/adapter-kernel";
import type {
  CapabilityGap,
  ContentType,
  Field,
  IrDocument,
  ListColumn,
  ListFilter,
} from "@camis/ir-schema";
import { recordVariables, toRecordFilter, type RecordFilter } from "@camis/permissions";
import { emitField } from "./fields";
import { PHP_MARKER } from "./hooks/names";
import { snakeColumn } from "./names";
import { panelFieldEmit, type PanelFieldEmit } from "./panel-fields";
import { phpSingleQuoted } from "./php-literal";

const TEXT_COLUMN = "Filament\\Tables\\Columns\\TextColumn";
const FILTERS_NAMESPACE = "App\\Filament\\CamisPanel\\Filters";

/** A path's column as Filament names it: a field's column, or a relation's `relation.column`. */
export const listColumnName = (path: string): string => {
  const [head, tail] = path.split(".") as [string, string | undefined];
  return tail === undefined ? snakeColumn(head) : `${head}.${snakeColumn(tail)}`;
};

const fieldOf = (ct: ContentType, name: string): Field | undefined =>
  ct.fields.find((f) => f.name === name);

export interface ListCode {
  columns: string[];
  /** `->defaultSort(...)` and the page size. */
  tail: string;
  filters: string[];
  imports: string[];
}

const columnCode = (
  ct: ContentType,
  c: ListColumn,
  ownEmit: (f: Field) => PanelFieldEmit | undefined,
  imports: Set<string>,
): string => {
  imports.add(TEXT_COLUMN);
  const label = c.label === undefined ? "" : `->label(${phpSingleQuoted(c.label)})`;
  const sortable = c.sortable === true ? "->sortable()" : "";
  if ("count" in c) {
    return `TextColumn::make('${snakeColumn(c.count)}_count')${label}->counts('${c.count}')${sortable}`;
  }
  const field = c.path.includes(".") ? undefined : fieldOf(ct, c.path);
  const emit = field === undefined ? undefined : ownEmit(field);
  if (emit !== undefined) {
    imports.add(emit.tableImport);
    (emit.panelTableImports ?? []).forEach((i) => imports.add(i));
  }
  const base = emit?.tableColumn ?? `TextColumn::make('${listColumnName(c.path)}')`;
  const format =
    c.format === "badge"
      ? "->badge()"
      : c.format === "dateTime"
        ? "->dateTime()"
        : c.format === "since"
          ? "->since()"
          : "";
  return `${base}${label}${format}${c.searchable === true ? "->searchable()" : ""}${sortable}`;
};

const filterCode = (
  ct: ContentType,
  f: ListFilter,
  embed: boolean,
  imports: Set<string>,
  gaps: CapabilityGap[],
): string | undefined => {
  const label = f.label === undefined ? "" : `->label(${phpSingleQuoted(f.label)})`;
  if ("kind" in f) {
    imports.add("Filament\\Tables\\Filters\\TrashedFilter");
    return `TrashedFilter::make('${f.name}')${label}`;
  }
  if ("query" in f) {
    imports.add(`${FILTERS_NAMESPACE}\\${f.query}`);
    imports.add("Illuminate\\Database\\Eloquent\\Builder");
    if (f.options === undefined) {
      imports.add("Filament\\Tables\\Filters\\Filter");
      return `Filter::make('${f.name}')${label}->toggle()->query(fn (Builder $query): Builder => app(${f.query}::class)->apply($query, true))`;
    }
    imports.add("Filament\\Tables\\Filters\\SelectFilter");
    const options = Object.entries(f.options)
      .map(([v, l]) => `${phpSingleQuoted(v)} => ${phpSingleQuoted(l)}`)
      .join(", ");
    return `SelectFilter::make('${f.name}')${label}->options([${options}])->query(fn (Builder $query, array $data): Builder => app(${f.query}::class)->apply($query, $data['value'] ?? null))`;
  }
  const field = fieldOf(ct, f.field)!;
  const column = snakeColumn(field.name);
  if (field.type === "boolean") {
    imports.add("Filament\\Tables\\Filters\\TernaryFilter");
    return `TernaryFilter::make('${column}')${label}`;
  }
  if (field.type === "enumeration") {
    imports.add("Filament\\Tables\\Filters\\SelectFilter");
    const emit = panelFieldEmit(field, emitField(field), embed);
    (emit.panelFormImports ?? []).forEach((i) => imports.add(i));
    const options = /->options\((.*)\)$/.exec(
      emit.formComponent.replace(/->helperText\(.*$/, "").replace(/->required\(\)$/, ""),
    )?.[1];
    return `SelectFilter::make('${column}')${label}->options(${options})`;
  }
  gaps.push({
    feature: "listFilterField",
    location: { contentType: ct.name, field: field.name },
    severity: "downgrade",
    message: `the admin filters a list by an enumeration's or a boolean's values; "${field.name}" is a ${field.type}, so its filter is not offered`,
  });
  return undefined;
};

/** A type's shaped admin list, or undefined where it shapes none. */
export const listCode = (
  ct: ContentType,
  ownEmit: (f: Field) => PanelFieldEmit | undefined,
  embed: boolean,
  gaps: CapabilityGap[],
): ListCode | undefined => {
  const list = ct.list;
  if (list === undefined) return undefined;
  const imports = new Set<string>();
  const columns = (list.columns ?? []).map((c) => columnCode(ct, c, ownEmit, imports));
  const filters = (list.filters ?? []).flatMap((f) => {
    const code = filterCode(ct, f, embed, imports, gaps);
    return code === undefined ? [] : [code];
  });
  const sort =
    list.sort === undefined
      ? ""
      : `\n            ->defaultSort('${listColumnName(list.sort.by)}', '${list.sort.direction ?? "asc"}')`;
  const page =
    list.perPage === undefined
      ? ""
      : `\n            ->paginationPageOptions([${[...new Set([list.perPage, 50, 100])].sort((a, b) => a - b).join(", ")}])\n            ->defaultPaginationPageOption(${list.perPage})`;
  return { columns, tail: `${sort}${page}`, filters, imports: [...imports] };
};

/** The relations other types declare an inverse of on `type`: its model has them too. */
const inverseRelationsOf = (type: string, doc: IrDocument): string[] =>
  doc.contentTypes.flatMap((other) =>
    other.fields.flatMap((f) =>
      f.type === "relation" && f.target === type && f.inverse !== undefined ? [f.inverse] : [],
    ),
  );

/** Where a list reads a relation the IR does not declare: only the host app's model can say. */
export const listPathGaps = (ct: ContentType, doc: IrDocument): CapabilityGap[] => {
  const relations = new Set([
    ...ct.fields.filter((f) => f.type === "relation").map((f) => f.name),
    ...inverseRelationsOf(ct.name, doc),
  ]);
  const read = [
    ...(ct.list?.columns ?? []).map((c) =>
      "count" in c
        ? c.count
        : c.path.split(".")[1] === undefined
          ? undefined
          : c.path.split(".")[0],
    ),
  ].filter((r): r is string => r !== undefined);
  return [...new Set(read)]
    .filter((r) => !relations.has(r))
    .map((r) => ({
      feature: "listPath",
      location: { contentType: ct.name },
      severity: "error" as const,
      message: `the list of "${ct.name}" reads relation "${r}", which the IR does not declare: declare it, or embed the panel in an app whose model has it`,
    }));
};

/**
 * What a Content Manager list (the Strapi API style's) leaves to its view configuration: its
 * columns, order and page size, and creating or editing entries, which the roles' grants decide.
 */
export const contentManagerListGaps = (ct: ContentType): CapabilityGap[] => {
  const list = ct.list;
  if (list === undefined || ct.kind === "single") return [];
  const unsaid = [
    ...(list.columns === undefined ? [] : ["columns"]),
    ...(list.sort === undefined ? [] : ["sort"]),
    ...(list.perPage === undefined ? [] : ["perPage"]),
    ...(list.readOnly === undefined ? [] : ["readOnly"]),
  ];
  return unsaid.length === 0
    ? []
    : [
        {
          feature: "contentManagerList",
          location: { contentType: ct.name },
          severity: "downgrade",
          message: `the Content Manager lists "${ct.name}" as its view configures ("Configure the view"), so the list's ${unsaid.join(", ")} ${unsaid.length === 1 ? "is" : "are"} not applied; whether an admin creates or edits entries is its roles' grants'`,
        },
      ];
};

const whereCode = (f: RecordFilter, ct: ContentType, outer: boolean): string | undefined => {
  if (f.kind === "caller") return undefined;
  if (f.kind === "eq") {
    const variable = recordVariables(ct).get(f.variable)!;
    const column = variable.relation
      ? `${snakeColumn(variable.field)}_id`
      : snakeColumn(variable.field);
    if (f.value.kind !== "literal") return undefined;
    const v = f.value.value;
    return v === null
      ? `->whereNull('${column}')`
      : `->where('${column}', ${typeof v === "string" ? phpSingleQuoted(v) : JSON.stringify(v)})`;
  }
  const parts = f.args.map((a) => whereCode(a, ct, false));
  if (parts.some((p) => p === undefined)) return undefined;
  if (f.kind === "and") {
    const chain = (parts as string[]).join("");
    return outer ? chain : `->where(fn (Builder $query) => $query${chain})`;
  }
  const chain = (parts as string[])
    .map((p, i) => (i === 0 ? p : p.replace(/^->where/, "->orWhere")))
    .join("");
  return `->where(fn (Builder $query) => $query${chain})`;
};

/** A list's scope as the query's where clauses, or a gap where Ring 1 says what no query can. */
export const scopeCode = (ct: ContentType, gaps: CapabilityGap[]): string => {
  const scope = ct.list?.scope;
  if (scope === undefined) return "";
  const vars = recordVariables(ct);
  const filter = toRecordFilter(scope, (v) => vars.get(v)?.type, []);
  const code = filter === null ? undefined : whereCode(filter, ct, true);
  if (code === undefined) {
    gaps.push({
      feature: "listScope",
      location: { contentType: ct.name },
      severity: "error",
      message: `the list scope of "${ct.name}" must be equalities of its fields with values, joined by and/or, to be a query`,
    });
    return "";
  }
  return code;
};

const filterContract = `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Filament\\CamisPanel\\Contracts;

use Illuminate\\Database\\Eloquent\\Builder;

/** Narrows an admin list's query: true for a switch, the chosen option's value otherwise. */
interface ListFilter
{
    public function apply(Builder $query, mixed $value): Builder;
}
`;

const filterStub = (name: string, ct: ContentType): string => `<?php

declare(strict_types=1);

namespace ${FILTERS_NAMESPACE};

use App\\Filament\\CamisPanel\\Contracts\\ListFilter;
use Illuminate\\Database\\Eloquent\\Builder;

// Ring 2 list filter — hand-written. camis seeds this once and never overwrites it.
final class ${name} implements ListFilter
{
    public function apply(Builder $query, mixed $value): Builder
    {
        // TODO: narrow the ${ct.name} list for "${name}".
        return $query;
    }
}
`;

/** The filter contract and a seeded hook per query filter. */
export const listFiles = (types: readonly ContentType[]): GeneratedFile[] => {
  const hooks = types.flatMap((ct) =>
    (ct.list?.filters ?? []).flatMap((f) => ("query" in f ? [{ name: f.query, ct }] : [])),
  );
  if (hooks.length === 0) return [];
  return [
    { path: "app/Filament/CamisPanel/Contracts/ListFilter.php", content: filterContract },
    ...hooks.map(({ name, ct }) => ({
      path: `app/Filament/CamisPanel/Filters/${name}.php`,
      content: filterStub(name, ct),
      mode: "seed" as const,
    })),
  ];
};
