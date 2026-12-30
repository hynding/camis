import { manyToManyTable, manyToManyTables } from "@camis/adapter-kernel";
import { foreignKeyOnDelete } from "./on-delete";
import {
  fieldApiName,
  type ContentType,
  type Field,
  type IrDocument,
  type RelationKind,
} from "@camis/ir-schema";
import { filamentNames, snake, snakeColumn } from "./names";

/** The field types Strapi's Content Manager lets a relation's entries be titled by. */
const MAIN_FIELD_TYPES = new Set([
  "string",
  "boolean",
  "color",
  "text",
  "uid",
  "email",
  "enumeration",
  "integer",
  "bigInteger",
  "float",
  "decimal",
  "date",
  "dateTime",
  "time",
  "timestamp",
]);

// Strapi's default main field: the first string attribute, else the id.
const defaultMainColumn = (ct: ContentType | undefined): string => {
  const main = ct?.fields.find((f) => f.type === "string");
  return main === undefined ? "id" : snakeColumn(main.name);
};

/**
 * The fields of a relation's target Strapi's view may label a linked entry by (its "entry
 * title"), by the keys they go by on the API, with their columns; the default is the first
 * string field, else the id.
 */
export const relationMainFields = (
  doc: IrDocument,
  target: string,
): Pick<AdminRelation, "mainField" | "mainFields"> => {
  const ct = doc.contentTypes.find((c) => c.name === target);
  const columns: Record<string, string> = { id: "id" };
  for (const f of ct?.fields ?? []) {
    if (MAIN_FIELD_TYPES.has(f.type)) columns[fieldApiName(f)] = snakeColumn(f.name);
  }
  const fallback = defaultMainColumn(ct);
  const main = Object.entries(columns).find(([, column]) => column === fallback);
  return { mainField: main?.[0] ?? "id", mainFields: columns };
};

const REL_NS = "Illuminate\\Database\\Eloquent\\Relations";

export interface RelationMethod {
  import: string;
  php: string;
}
export interface PivotTable {
  table: string;
  leftTable: string;
  rightTable: string;
  leftFk: string;
  rightFk: string;
  /** The table of a type's relation to itself, named by the relation. */
  own?: true;
  /** The columns of the link order, where the table's own migration makes them. */
  orders?: string[];
}
/** A foreign key column a relation puts on a content type's table. */
export interface ForeignKeyColumn {
  column: string;
  /** The content type whose table the key points at. */
  references: string;
  table: string;
  /** The column without its constraint: `$table->foreignId('author_id')->nullable()`. */
  definition: string;
  /** What deleting the referenced row does, as a constraint modifier (`->nullOnDelete()`), or "". */
  onDelete: string;
}

/** The column with its constraint, as a create-table migration declares it. */
export const constrainedColumn = (key: ForeignKeyColumn): string =>
  `${key.definition}->constrained('${key.table}')${key.onDelete}`;

/** A relation attribute as the admin shows it on the type that holds it (its own or an inverse). */
export interface AdminRelation {
  /** The attribute's name on this type, as Strapi's schema names it. */
  attribute: string;
  /** The model's relation method. */
  relation: string;
  /** The form component's state path: the foreign key, or the relation for a to-many. */
  component: string;
  /** The target's main field, which the admin labels a linked entry by. */
  titleAttribute: string;
  /** The same main field by its key on the API, as Strapi's view names it. */
  mainField: string;
  /** Every field of the target a view may label a linked entry by, with its column. */
  mainFields: Record<string, string>;
  multiple: boolean;
  /** The relation's kind as Strapi's schema names it on this side: an inverse sees it reversed. */
  kind: RelationKind;
  /** The target keeps drafts, which links go through, so a filter offers its drafts only. */
  drafts: boolean;
  /** An admin role reads the target only under a condition: a filter offers what it reads. */
  scoped: boolean;
}

export interface ResolvedRelations {
  methods: Map<string, RelationMethod[]>;
  formFields: Map<string, string[]>;
  /** Each type's relation attributes in the admin, in the order of formFields. */
  adminRelations: Map<string, AdminRelation[]>;
  fkColumns: Map<string, ForeignKeyColumn[]>;
  fkNames: Map<string, string[]>; // plain FK column names (for $fillable)
  pivots: PivotTable[];
  /**
   * The types picking the side of a relation holding no key, which `InverseLinks` writes: a save of
   * one moves rows of another type, so its pages write in a transaction.
   */
  inverseHolders: Set<string>;
}

const push = <V>(m: Map<string, V[]>, k: string, v: V): void => {
  const a = m.get(k) ?? [];
  a.push(v);
  m.set(k, a);
};

const method = (
  rel: string,
  name: string,
  target: string,
  args: string,
  chain = "",
): RelationMethod => ({
  import: `${REL_NS}\\${rel}`,
  php: `    public function ${name}(): ${rel}\n    {\n        return $this->${rel[0]!.toLowerCase() + rel.slice(1)}(${target}::class, ${args})${chain};\n    }`,
});

// Links the admin's multi-select (or any attach) writes take the end of both sides' lists.
const LINK_PIVOT = "->using(\\App\\Support\\StrapiLinkPivot::class)";

type RelationField = Extract<Field, { type: "relation" }>;

/**
 * The key column a one-to-many puts on its target's rows, named by its inverse, or without one by
 * the type holding the relation (`owner`).
 */
export const oneToManyKeyColumn = (owner: string, field: RelationField): string =>
  `${snakeColumn(field.inverse ?? snake(owner))}_id`;

/**
 * The rows an admin account may read of a type some admin role reads under a condition: its
 * model's forAdmin scope, which the Content Manager lists through and its relation filters offer.
 * A filter offering more would show the titles of entries the account may not open.
 */
export const ADMIN_READABLE = "->forAdmin(\\Filament\\Facades\\Filament::auth()->user())";

/**
 * Admin pickers offer the rows a link may hold: a draft-and-publish target's drafts, which every
 * link goes through, and a localized target's rows in the record's locale (the default locale,
 * from a type that is not localized). Of a type an admin role reads under a condition
 * (`targetScoped`) they offer those the account reads and those the record's `relation` already
 * links (`AdminPickable`), so a save leaving such a link untouched keeps it.
 */
const pickable = (
  relation: string,
  targetVersioned: boolean,
  targetLocalized: boolean,
  sourceLocalized: boolean,
  targetScoped: boolean,
): string => {
  const narrow = [
    ...(targetVersioned ? ["->whereNull('published_at')"] : []),
    ...(targetLocalized
      ? [
          sourceLocalized
            ? "->where('locale', $get('locale'))"
            : "->where('locale', \\App\\Support\\StrapiLocales::default())",
        ]
      : []),
  ];
  if (narrow.length === 0 && !targetScoped) return "";
  const args = [
    "$query",
    ...(targetLocalized && sourceLocalized ? ["$get"] : []),
    ...(targetScoped ? ["$search", "$record"] : []),
  ];
  const query = targetScoped ? adminPickable(relation) : "$query";
  return `, modifyQueryUsing: fn (${args.join(", ")}) => ${query}${narrow.join("")}`;
};

/** The rows of a type an admin role reads under a condition that a picker of `relation` offers. */
export const adminPickable = (relation: string): string =>
  `\\App\\Support\\AdminPickable::query($query, $search, $record, '${relation}')`;

/**
 * How such a picker labels what it offers: by `title`, but an entry the account cannot read (one
 * the record already links) by a placeholder.
 */
export const adminPickableLabel = (scoped: boolean, title: string): string =>
  scoped
    ? `->getOptionLabelFromRecordUsing(fn (\\Illuminate\\Database\\Eloquent\\Model $record) => \\App\\Support\\AdminPickable::label($record, '${title}'))`
    : "";

/**
 * The rows `InverseLinks` reads and writes for a picker on the side of a relation that holds no
 * key: a draft-and-publish target's drafts (its published rows keep their links until the next
 * publish), and a localized target's rows in the record's locale.
 */
const narrowing = (
  targetVersioned: boolean,
  targetLocalized: boolean,
  sourceLocalized: boolean,
): string => {
  const narrow = [
    ...(targetVersioned ? ["->whereNull('published_at')"] : []),
    ...(targetLocalized
      ? [
          sourceLocalized
            ? "->where('locale', $record->getAttribute('locale'))"
            : "->where('locale', \\App\\Support\\StrapiLocales::default())",
        ]
      : []),
  ];
  return narrow.length === 0 ? "" : `, fn ($query) => $query${narrow.join("")}`;
};

/**
 * A picker for the side of a relation that holds no key (a one-to-many's many, a one-to-one's
 * inverse), as Strapi's edit view shows a relation from both sides: `InverseLinks` reads the
 * linked rows (in link order) and writes their keys one by one.
 */
const inversePicker = (
  name: string,
  multiple: boolean,
  titleAttribute: string,
  picker: string,
  scoped: boolean,
  narrow: string,
  required: boolean,
): string =>
  `Select::make('${name}')${multiple ? "->multiple()" : ""}->relationship(name: '${name}', titleAttribute: '${titleAttribute}'${picker})${adminPickableLabel(scoped, titleAttribute)}` +
  `->loadStateFromRelationshipsUsing(fn (Select $component, $record) => $component->state(\\App\\Support\\InverseLinks::linked($record->${name}()${narrow})))` +
  `->saveRelationshipsUsing(fn (Select $component, $record, $state) => \\App\\Support\\InverseLinks::sync($component, $record->${name}(), $state${narrow}${required ? ", required: true" : ""}))` +
  "->dehydrated(false)";

/**
 * `versioned` names the draft-and-publish content types: their published versions come and go
 * (unpublish deletes one), so a nullable foreign key to such a row unlinks rather than blocks.
 * `linkOrder` says the pivots keep Strapi's link order (the Strapi API style's `*_ord` columns).
 * `adminScoped` names the types an admin role reads under a condition (`adminScopedTypes`), and
 * `soft` the types whose deleted rows stay (`softDeletePlan`).
 */
export const resolveRelations = (
  doc: IrDocument,
  versioned: ReadonlySet<string> = new Set(),
  localized: ReadonlySet<string> = new Set(),
  linkOrder = false,
  adminScoped: ReadonlySet<string> = new Set(),
  soft: ReadonlySet<string> = new Set(),
): ResolvedRelations => {
  // A to-one or a pivot to a row whose version or locale can go away unlinks rather than blocks.
  const removable = (name: string): boolean => versioned.has(name) || localized.has(name);
  const picker = (target: string, source: string, relation: string): string =>
    pickable(
      relation,
      versioned.has(target),
      localized.has(target),
      localized.has(source),
      adminScoped.has(target),
    );
  const out: ResolvedRelations = {
    methods: new Map(),
    formFields: new Map(),
    adminRelations: new Map(),
    fkColumns: new Map(),
    fkNames: new Map(),
    pivots: [],
    inverseHolders: new Set(),
  };
  const byName = new Map(doc.contentTypes.map((ct) => [ct.name, ct]));
  const linkTables = manyToManyTables(doc, snake);
  const names = (n: string): ReturnType<typeof filamentNames> =>
    filamentNames(byName.get(n) as ContentType);
  const label = (n: string): string => defaultMainColumn(byName.get(n));
  const mainFields = (n: string): Pick<AdminRelation, "mainField" | "mainFields"> =>
    relationMainFields(doc, n);
  // The side of a relation holding no key, picked on `holder` among the `rows` type's entries.
  const pickInverse = (
    holder: string,
    rows: string,
    name: string,
    kind: "oneToMany" | "oneToOne",
    required: boolean,
  ): void => {
    out.inverseHolders.add(holder);
    const multiple = kind === "oneToMany";
    push(
      out.formFields,
      holder,
      inversePicker(
        name,
        multiple,
        label(rows),
        picker(rows, holder, name),
        adminScoped.has(rows),
        narrowing(versioned.has(rows), localized.has(rows), localized.has(holder)),
        required,
      ),
    );
    push(out.adminRelations, holder, {
      attribute: name,
      relation: name,
      component: name,
      titleAttribute: label(rows),
      ...mainFields(rows),
      multiple,
      kind,
      drafts: versioned.has(rows),
      scoped: adminScoped.has(rows),
    });
  };

  for (const ct of doc.contentTypes) {
    for (const rawField of ct.fields) {
      if (rawField.type !== "relation") continue;
      const f = rawField as RelationField;
      const kind: RelationKind = f.relationKind;
      const owner = ct.name;
      const target = f.target;
      const ownerN = names(owner);
      const targetN = names(target);
      const required = f.required === true;

      if (kind === "manyToOne" || kind === "oneToOne") {
        const fk = `${snakeColumn(f.name)}_id`;
        // A soft-deleted target's rows stay, so a link that includes deleted entries still reads them.
        const trashed = f.includeDeleted === true && soft.has(target) ? "->withTrashed()" : "";
        push(out.methods, owner, method("BelongsTo", f.name, targetN.model, `'${fk}'`, trashed));
        // A document with a row per version or locale links its target from each of them.
        const unique = kind === "oneToOne" && !removable(owner) ? "->unique()" : "";
        push(out.fkColumns, owner, {
          column: fk,
          references: target,
          table: targetN.table,
          definition: `$table->foreignId('${fk}')${required ? "" : "->nullable()"}${unique}`,
          onDelete:
            foreignKeyOnDelete(f.onDelete) ??
            (!required && removable(target) ? "->nullOnDelete()" : ""),
        });
        push(out.fkNames, owner, fk);
        push(
          out.formFields,
          owner,
          `Select::make('${fk}')->relationship(name: '${f.name}', titleAttribute: '${label(target)}'${picker(target, owner, f.name)})${adminPickableLabel(adminScoped.has(target), label(target))}`,
        );
        push(out.adminRelations, owner, {
          attribute: f.name,
          relation: f.name,
          component: fk,
          titleAttribute: label(target),
          ...mainFields(target),
          multiple: false,
          kind,
          drafts: versioned.has(target),
          scoped: adminScoped.has(target),
        });
        if (f.inverse !== undefined) {
          push(
            out.methods,
            target,
            method(kind === "oneToOne" ? "HasOne" : "HasMany", f.inverse, ownerN.model, `'${fk}'`),
          );
          pickInverse(
            target,
            owner,
            f.inverse,
            kind === "manyToOne" ? "oneToMany" : "oneToOne",
            required,
          );
        }
      } else if (kind === "oneToMany") {
        const fk = oneToManyKeyColumn(owner, f);
        push(out.methods, owner, method("HasMany", f.name, targetN.model, `'${fk}'`));
        pickInverse(owner, target, f.name, "oneToMany", false);
        push(out.fkColumns, target, {
          column: fk,
          references: owner,
          table: ownerN.table,
          definition: `$table->foreignId('${fk}')->nullable()`,
          onDelete: removable(owner) ? "->nullOnDelete()" : "",
        });
        push(out.fkNames, target, fk);
        if (f.inverse !== undefined) {
          push(out.methods, target, method("BelongsTo", f.inverse, ownerN.model, `'${fk}'`));
          push(
            out.formFields,
            target,
            `Select::make('${fk}')->relationship(name: '${f.inverse}', titleAttribute: '${label(owner)}'${picker(owner, target, f.inverse)})${adminPickableLabel(adminScoped.has(owner), label(owner))}`,
          );
          push(out.adminRelations, target, {
            attribute: f.inverse,
            relation: f.inverse,
            component: fk,
            titleAttribute: label(owner),
            ...mainFields(owner),
            multiple: false,
            kind: "manyToOne",
            drafts: versioned.has(owner),
            scoped: adminScoped.has(owner),
          });
        }
      } else {
        // manyToMany
        const link = manyToManyTable(linkTables, owner, f);
        const { table: pivot, ownerKey: ownerFk, targetKey: targetFk } = link;
        const { own } = link;
        const chain = linkOrder ? LINK_PIVOT : "";
        push(
          out.methods,
          owner,
          method(
            "BelongsToMany",
            f.name,
            targetN.model,
            `'${pivot}', '${ownerFk}', '${targetFk}'`,
            chain,
          ),
        );
        push(
          out.formFields,
          owner,
          `Select::make('${f.name}')->multiple()->relationship(name: '${f.name}', titleAttribute: '${label(target)}'${picker(target, owner, f.name)})${adminPickableLabel(adminScoped.has(target), label(target))}`,
        );
        push(out.adminRelations, owner, {
          attribute: f.name,
          relation: f.name,
          component: f.name,
          titleAttribute: label(target),
          ...mainFields(target),
          multiple: true,
          kind,
          drafts: versioned.has(target),
          scoped: adminScoped.has(target),
        });
        if (f.inverse !== undefined) {
          push(
            out.methods,
            target,
            method(
              "BelongsToMany",
              f.inverse,
              ownerN.model,
              `'${pivot}', '${targetFk}', '${ownerFk}'`,
              chain,
            ),
          );
          push(
            out.formFields,
            target,
            `Select::make('${f.inverse}')->multiple()->relationship(name: '${f.inverse}', titleAttribute: '${label(owner)}'${picker(owner, target, f.inverse)})${adminPickableLabel(adminScoped.has(owner), label(owner))}`,
          );
          push(out.adminRelations, target, {
            attribute: f.inverse,
            relation: f.inverse,
            component: f.inverse,
            titleAttribute: label(owner),
            ...mainFields(owner),
            multiple: true,
            kind,
            drafts: versioned.has(owner),
            scoped: adminScoped.has(owner),
          });
        }
        const sides = [
          { table: ownerN.table, key: ownerFk },
          { table: targetN.table, key: targetFk },
        ] as const;
        // The plain table's sides are in the order of its name.
        const [left, right] = own || snake(owner) < snake(target) ? sides : [sides[1], sides[0]];
        // Another relation between the two types has the table already (sharedLinkGaps).
        if (!out.pivots.some((p) => p.table === pivot))
          out.pivots.push({
            table: pivot,
            leftTable: left.table,
            rightTable: right.table,
            leftFk: left.key,
            rightFk: right.key,
            ...(own ? { own: true as const } : {}),
            ...(own && linkOrder ? { orders: [link.targetOrder, link.ownerOrder] } : {}),
          });
      }
    }
  }
  return out;
};
