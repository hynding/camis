import { stableJson, withMarker } from "@camis/adapter-kernel";
import type { IrDocument } from "@camis/ir-schema";
import { relationPathVariables } from "@camis/permissions";
import { expressNames, snakeColumn } from "../names";
import type { ExpressPermissions } from "./project";

interface RelationLoad {
  /** The row's foreign key column the relation keeps. */
  column: string;
  /** The target's table, as the schema exports it. */
  table: string;
  /** Each relation path read, by the target's column it reads. */
  reads: Record<string, string>;
}

const loads = (perms: ExpressPermissions, doc: IrDocument): Map<string, RelationLoad[]> => {
  const byType = new Map<string, RelationLoad[]>();
  for (const [type, names] of Object.entries(perms.paths ?? {})) {
    const ct = doc.contentTypes.find((c) => c.name === type)!;
    const variables = relationPathVariables(ct, doc.contentTypes);
    const byRelation = new Map<string, RelationLoad>();
    for (const name of names) {
      const path = variables.get(name)!;
      const target = doc.contentTypes.find((c) => c.name === path.target)!;
      const load = byRelation.get(path.relation) ?? {
        column: `${snakeColumn(path.relation)}_id`,
        table: expressNames(target).table,
        reads: {},
      };
      load.reads[name] = path.read.relation
        ? `${snakeColumn(path.read.field)}_id`
        : snakeColumn(path.read.field);
      byRelation.set(path.relation, load);
    }
    byType.set(type, [...byRelation.values()]);
  }
  return byType;
};

/** Whether any type's condition reads a relation path, so the project loads related entries. */
export const readsRelationPaths = (perms: ExpressPermissions): boolean =>
  Object.keys(perms.paths ?? {}).length > 0;

/**
 * `src/permissions/related.ts`: the entries a row's owning relations hold, loaded for the relation
 * paths its type's conditions read (issue #99) and kept on the row under a symbol, which no answer
 * serializes. A path is bound only where its relation holds an entry, so a condition reading it on
 * a row whose relation holds none is answered UNKNOWN_VAR by Ring 1 and denies.
 */
export const emitRelated = (perms: ExpressPermissions, doc: IrDocument): string => {
  const byType = loads(perms, doc);
  const tables = [...new Set([...byType.values()].flat().map((l) => l.table))].sort();
  const entries = [...byType]
    .map(
      ([type, list]) =>
        `  ${JSON.stringify(type)}: [\n${list
          .map(
            (l) =>
              `    {\n      column: ${JSON.stringify(l.column)},\n      load: (executor, ids) => executor.select().from(${l.table}).where(inArray(${l.table}.id, ids)),\n      reads: ${stableJson(l.reads).trimEnd().replace(/\n/g, "\n      ")},\n    },`,
          )
          .join("\n")}\n  ],`,
    )
    .join("\n");
  return withMarker(`import { inArray } from "drizzle-orm";
import type { Executor } from "../db/atomic";
import { ${tables.join(", ")} } from "../db/schema";
import type { Value } from "../ring1/runtime";

/** Where a row keeps the values of the relation paths it is checked by. */
export const RELATED = Symbol("related");

type Row = Record<string, unknown>;

interface RelationLoad {
  column: string;
  load: (executor: Executor, ids: number[]) => Promise<Row[]>;
  reads: Record<string, string>;
}

const LOADS: Record<string, RelationLoad[]> = {
${entries}
};

/** Each row with the relation paths its type's conditions read, loaded in one query a relation. */
export const withRelatedAll = async <T extends Row>(
  executor: Executor,
  type: string,
  rows: T[],
): Promise<T[]> => {
  const bound = rows.map((): Record<string, Value> => ({}));
  for (const { column, load, reads } of LOADS[type] ?? []) {
    const ids = [...new Set(rows.map((row) => row[column]).filter((id) => typeof id === "number"))];
    const found = ids.length === 0 ? [] : await load(executor, ids);
    const byId = new Map(found.map((entry) => [entry.id, entry]));
    rows.forEach((row, i) => {
      const entry = byId.get(row[column]);
      if (entry === undefined) return;
      for (const [name, read] of Object.entries(reads)) bound[i]![name] = (entry[read] ?? null) as Value;
    });
  }
  return rows.map((row, i) => ({ ...row, [RELATED]: bound[i] }));
};

/** The row with the relation paths its type's conditions read; no row, none. */
export const withRelated = async <T extends Row | undefined>(
  executor: Executor,
  type: string,
  row: T,
): Promise<T> =>
  row === undefined ? row : ((await withRelatedAll(executor, type, [row as Row]))[0] as T);
`);
};
