import { columnField, type ExpandedScalar, type ExpandedTable } from "@camis/adapter-kernel";
import type { Component, ContentType, IrDocument } from "@camis/ir-schema";
import { componentLayout, type LaidOutField } from "./component-layout";
import {
  componentRelationMethod,
  componentRelationPicker,
  componentRelations,
  type ComponentRelation,
} from "./component-relations";
import { emitField, type FieldEmit } from "./fields";
import { attributesProperty } from "./model";
import { constrainedTo } from "./identifiers";
import { withMilliseconds } from "./migration";
import { filamentNames, snake, snakeColumn } from "./names";
import type { RelationMethod } from "./relations";
import { mediaFileTypes, mediaPickerArguments } from "./strapi-api/upload/media";
import { mediaRelationMethod } from "./strapi-api/upload/media-runtime";

const studlySegment = (segment: string): string =>
  segment.charAt(0).toUpperCase() + segment.slice(1);

export const camelPath = (path: string[]): string =>
  path.map((s, i) => (i === 0 ? s : studlySegment(s))).join("");

/** The column a dynamic zone member's row keeps its place in the zone by. */
export const ITEM_POSITION_COLUMN = "position";

/**
 * The column a repeatable's row keeps its place in the list by, on the Strapi API style. A field's
 * column never starts with an underscore (a field name starts with a letter), so no field of the
 * component can take it, as a field named `position` takes a zone member's.
 */
export const SEQUENCE_COLUMN = "_position";

/** The column the item's rows keep their place by, if they keep one. */
export const placeColumn = (
  child: Pick<ChildTableEmit, "ordered" | "sequenced">,
): string | undefined =>
  child.ordered === true
    ? ITEM_POSITION_COLUMN
    : child.sequenced === true
      ? SEQUENCE_COLUMN
      : undefined;

/** A repeatable's place, kept only when it is not a zone member's. */
const sequencedOnly = (child: Pick<ChildTableEmit, "ordered" | "sequenced">): boolean =>
  child.ordered !== true && child.sequenced === true;

export interface ChildTableEmit {
  table: string;
  model: string;
  fk: string;
  /** The table the foreign key points at: the entry's, or the item's this one is nested in. */
  parentTable: string;
  relationName: string;
  /** The component its rows are items of, and the field-name path to it from the row holding it. */
  component: Component;
  path: string[];
  emits: FieldEmit[];
  /** The field-name path within the item to each of `emits`. */
  emitPaths: string[][];
  /** A dynamic zone member's rows: they keep the item's place in the zone. */
  ordered?: boolean;
  /**
   * A repeatable's rows on the Strapi API style: they keep the order they were sent in, as Strapi
   * does, in a nullable place (a row written without one goes last). A zone member's `ordered`
   * place wins over it.
   */
  sequenced?: boolean;
  /** Its media fields, when the project has a media library: links to its files, not columns. */
  media: ChildMedia[];
  /** Relations inside the item, held by its row. */
  relations: ComponentRelation[];
  /** Repeatables inside the item: tables of their own, keyed by the item's id. */
  children: ChildTableEmit[];
}

/** What a child table needs beyond its own expansion: relation targets, and the row holding it. */
export interface ChildContext {
  doc: IrDocument;
  /** The item table this one is nested in; the entry's when absent. */
  parent?: ChildTableEmit;
}

/** A media field of a repeatable component's item, linked to the library through its own row. */
export interface ChildMedia {
  /** Its path within the item. */
  path: string[];
  /** The same path in the keys its fields go by on the API. */
  apiPath: string[];
  /** The item model's relation to its files. */
  method: string;
  multiple: boolean;
  /** The kinds of file it takes, when not every kind. */
  allowedTypes?: string[];
  /** The MIME types it takes, when it states them. */
  mimeTypes?: string[];
}

/**
 * With `linksMedia` (the Strapi API style keeps a media library) an item's media fields become
 * links from its own row, as Strapi links a component's; otherwise each is a path column.
 */
export const childTableEmit = (
  ct: ContentType,
  table: ExpandedTable,
  linksMedia = false,
  context?: ChildContext,
): ChildTableEmit => {
  const owner = filamentNames(ct);
  const parent = context?.parent;
  const pathSnake = table.path.map(snakeColumn).join("_");
  const isLink = (s: ExpandedScalar): boolean => linksMedia && s.field.type === "media";
  const name = parent?.table ?? owner.table;
  const model = `${parent?.model ?? owner.model}${table.path.map(studlySegment).join("")}`;
  const self = {
    table: `${name}_${pathSnake}`,
    model,
    fk: parent === undefined ? `${snake(ct.name)}_id` : `${snake(parent.model)}_id`,
    parentTable: name,
    relationName: camelPath(table.path),
    component: table.component,
    path: table.path,
    emits: table.scalars
      .filter((s) => !isLink(s))
      .map((s) => emitField(columnField(s), s.path.map(snakeColumn).join("_"))),
    emitPaths: table.scalars.filter((s) => !isLink(s)).map((s) => s.path),
    media: table.scalars.filter(isLink).map((s) => ({
      path: s.path,
      apiPath: s.apiPath,
      method: camelPath(s.path),
      multiple: s.field.type === "media" && s.field.multiple === true,
      ...mediaFileTypes(s.field),
    })),
  };
  const holderKey = `${snake(model)}_id`;
  const relations =
    context === undefined
      ? []
      : componentRelations(context.doc, self.table, holderKey, table.relations);
  // The Strapi API style keeps a repeatable's items in the order they were sent.
  const emit: ChildTableEmit = {
    ...self,
    ...(context === undefined ? {} : { sequenced: true }),
    relations,
    children: [],
  };
  emit.children =
    context === undefined
      ? []
      : table.tables.map((t) =>
          childTableEmit(ct, t, linksMedia, { doc: context.doc, parent: emit }),
        );
  return emit;
};

/**
 * A unique field's column without its unique index: Strapi's check skips an empty value and a
 * nested repeatable's own items, which a database constraint would refuse, so the validator alone
 * answers for a component's.
 */
export const withoutUniqueIndex = (emit: FieldEmit): FieldEmit => ({
  ...emit,
  migration: emit.migration.replace("->unique()", ""),
});

/** The table and every table nested in its items, with no unique index on their columns. */
export const childWithoutUniqueIndex = (child: ChildTableEmit): ChildTableEmit => ({
  ...child,
  emits: child.emits.map(withoutUniqueIndex),
  children: child.children.map(childWithoutUniqueIndex),
});

/** The table and every table nested in its items, parents first. */
export const childTablesWithin = (child: ChildTableEmit): ChildTableEmit[] => [
  child,
  ...child.children.flatMap(childTablesWithin),
];

/** Whether deleting an item must go one row at a time: it, or an item nested in it, links files. */
export const linksFilesWithin = (child: ChildTableEmit): boolean =>
  child.media.length > 0 || child.children.some(linksFilesWithin);

export const childMigrationFilename = (child: ChildTableEmit, ordinal: number): string =>
  `database/migrations/0001_01_02_${String(ordinal).padStart(6, "0")}_create_${child.table}_table.php`;

export const emitChildMigration = (child: ChildTableEmit, milliseconds = false): string => {
  const columns = [
    ...child.emits.map((e) => (milliseconds ? withMilliseconds(e.migration) : e.migration)),
    ...child.relations.flatMap((r) =>
      r.foreignKey === null
        ? []
        : [
            `${r.foreignKey.definition}${constrainedTo(child.table, r.foreignKey.column, r.foreignKey.table)}${r.foreignKey.onDelete}`,
          ],
    ),
  ]
    .map((line) => `            ${line};`)
    .join("\n");
  return `<?php

declare(strict_types=1);

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('${child.table}', function (Blueprint $table): void {
            $table->id();
            $table->foreignId('${child.fk}')${constrainedTo(child.table, child.fk, child.parentTable)}->cascadeOnDelete();${child.ordered === true ? `\n            $table->unsignedInteger('${ITEM_POSITION_COLUMN}');` : sequencedOnly(child) ? `\n            $table->unsignedInteger('${SEQUENCE_COLUMN}')->nullable();` : ""}
${columns}
            $table->timestamps(${milliseconds ? "3" : ""});
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('${child.table}');
    }
};
`;
};

/** `fileModel` is the media library's model, which an item's media fields link to. */
export const emitChildModel = (
  child: ChildTableEmit,
  fileModel = "File",
  /** Strapi keeps milliseconds in every datetime column. */
  milliseconds = false,
): string => {
  const fillable = [
    ...(placeColumn(child) === undefined ? [] : [placeColumn(child)!]),
    ...child.emits.map((e) => e.column),
    ...child.relations.flatMap((r) => (r.foreignKey === null ? [] : [r.foreignKey.column])),
  ]
    .map((column) => `        '${column}',`)
    .join("\n");
  const casts = child.emits
    .filter((e) => e.cast !== undefined)
    .map((e) => `            '${e.column}' => ${e.cast},`)
    .join("\n");
  const castsMethod =
    casts.length > 0
      ? `\n    protected function casts(): array\n    {\n        return [\n${casts}\n        ];\n    }\n`
      : "";
  const media = child.media.map(
    (m) => `\n${mediaRelationMethod(m.path.join("."), m.method, fileModel)}\n`,
  );
  const methods = [
    ...child.children.map(childRelationMethod),
    ...child.relations.map(componentRelationMethod),
  ];
  const links = methods.map((m) => `\n${m.php}\n`);
  const imports = [...new Set(methods.map((m) => m.import))]
    .sort()
    .map((i) => `\nuse ${i};`)
    .join("");
  // Its nested items go one by one when any of them links files, so their links go too.
  const nestedFiles = child.children.filter(linksFilesWithin).map((c) => c.relationName);
  const hasMedia =
    child.media.length > 0 || nestedFiles.length > 0
      ? "\n    use \\App\\Models\\Concerns\\HasMedia;\n"
      : "";
  const stamps = milliseconds
    ? "\n    use \\App\\Models\\Concerns\\HasMillisecondTimestamps;\n"
    : "";
  const mediaComponents =
    nestedFiles.length > 0
      ? `\n    public const MEDIA_COMPONENTS = [${nestedFiles.map((r) => `'${r}'`).join(", ")}];\n`
      : "";
  return `<?php

declare(strict_types=1);

namespace App\\Models;

use Illuminate\\Database\\Eloquent\\Model;${imports}

class ${child.model} extends Model
{${hasMedia}${stamps}
    protected $table = '${child.table}';

    protected $fillable = [
${fillable}
    ];
${attributesProperty(child.emits)}${mediaComponents}${castsMethod}${sequencedOnly(child) ? placeHook(child) : ""}${media.join("")}${links.join("")}}
`;
};

/**
 * A repeatable's row written without a place (an admin save, an import, a writer that does not
 * know of it) goes after the items already there, so the list keeps the order rows were made in.
 */
const placeHook = (child: ChildTableEmit): string => `
    /** A row made without a place goes after the items already there. */
    protected static function booted(): void
    {
        static::creating(function (self $item): void {
            if ($item->getAttribute('${SEQUENCE_COLUMN}') === null) {
                $last = static::query()->where('${child.fk}', $item->getAttribute('${child.fk}'))->max('${SEQUENCE_COLUMN}');
                $item->setAttribute('${SEQUENCE_COLUMN}', $last === null ? 0 : (int) $last + 1);
            }
        });
    }
`;

// Ordered by the column that keeps the items' order, as PostgreSQL returns a row an update moved
// (a link a deleted target nulled) after the others.
export const childRelationMethod = (child: ChildTableEmit): RelationMethod => ({
  import: "Illuminate\\Database\\Eloquent\\Relations\\HasMany",
  php: `    public function ${child.relationName}(): HasMany\n    {\n        return $this->hasMany(${child.model}::class, '${child.fk}')${child.ordered === true ? `->orderBy('${ITEM_POSITION_COLUMN}')` : sequencedOnly(child) ? `->orderBy('${SEQUENCE_COLUMN}')->orderBy('id')` : "->orderBy('id')"};\n    }`,
});

export interface RepeaterEmit {
  component: string;
  imports: string[];
}

/**
 * `depth` is how many repeaters the item sits in (1 for an entry's own): a picker reaches the
 * record's locale that many items up. `pickers` says how a relation inside the item is picked.
 */
export const repeaterComponent = (
  child: ChildTableEmit,
  pickers: RelationPickers = NO_PICKERS,
  depth = 1,
  components?: readonly Component[],
): RepeaterEmit => {
  const nested = child.children.map((c) => repeaterComponent(c, pickers, depth + 1, components));
  const pad = "    ".repeat(depth - 1);
  const fields = childFields(child, {
    media: (m) => `MediaPicker::make('${m.method}', ${mediaPickerArguments(m)})`,
    relation: (r) => componentRelationPicker(r, pickers, pickers.locale(depth)),
    child: (_, i) => nested[i]!.component,
  });
  // On the Strapi-style admin the item's own view lays its fields out.
  const schema =
    components === undefined
      ? `[\n${fields.map((f) => `${pad}                ${f.code},`).join("\n")}\n${pad}            ]`
      : componentLayout(child.component, fields, components, `${pad}            `);
  return {
    // A repeatable's place is kept as the admin orders its items.
    component: `Repeater::make('${child.relationName}')->relationship()${sequencedOnly(child) ? `->orderColumn('${SEQUENCE_COLUMN}')` : ""}->schema(${schema})`,
    imports: [
      "Filament\\Forms\\Components\\Repeater",
      ...(components === undefined ? [] : ["App\\Support\\StrapiContentManager"]),
      ...child.emits.map((e) => e.formImport),
      ...(child.media.length > 0 ? ["App\\Filament\\Support\\MediaPicker"] : []),
      ...(child.relations.length > 0 ? ["Filament\\Forms\\Components\\Select"] : []),
      ...nested.flatMap((n) => n.imports),
    ],
  };
};

/**
 * An item's form fields, each with its path in the item: its columns, then its media, relations
 * and nested repeatables, written by the caller's own components for the last three.
 */
export const childFields = (
  child: ChildTableEmit,
  write: {
    media: (m: ChildMedia) => string;
    relation: (r: ComponentRelation) => string;
    child: (nested: ChildTableEmit, index: number) => string;
  },
): LaidOutField[] => [
  ...child.emits.map((e, i) => ({ path: child.emitPaths[i]!, code: e.formComponent })),
  ...child.media.map((m) => ({ path: m.path, code: write.media(m) })),
  ...child.relations.map((r) => ({ path: r.path, code: write.relation(r) })),
  ...child.children.map((n, i) => ({ path: n.path, code: write.child(n, i) })),
];

/** How the admin picks a relation inside a component: what the record's draft and locale narrow. */
export interface RelationPickers {
  versioned: ReadonlySet<string>;
  localized: ReadonlySet<string>;
  /** The types an admin role reads under a condition, offered through their forAdmin scope. */
  adminScoped: ReadonlySet<string>;
  /** The record's locale field seen from `depth` repeaters down, or null when it keeps none. */
  locale: (depth: number) => string | null;
}

export const NO_PICKERS: RelationPickers = {
  versioned: new Set(),
  localized: new Set(),
  adminScoped: new Set(),
  locale: () => null,
};

/** Pickers for a record of `ct`: its locale field is two levels up per repeater it sits in. */
export const relationPickers = (
  ct: ContentType,
  versioned: ReadonlySet<string>,
  localized: ReadonlySet<string>,
  adminScoped: ReadonlySet<string> = new Set(),
): RelationPickers => ({
  versioned,
  localized,
  adminScoped,
  locale: (depth) => (localized.has(ct.name) ? `${"../".repeat(2 * depth)}locale` : null),
});
