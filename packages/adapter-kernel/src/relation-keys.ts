import type { CapabilityGap, Field, IrDocument } from "@camis/ir-schema";

type RelationField = Extract<Field, { type: "relation" }>;

/** A relation, and the column it keeps its key in on a type's table. */
interface Key {
  relation: string;
  location: { contentType: string; field: string };
  /** The type whose rows hold the key. */
  holder: string;
  column: string;
  oneToMany: boolean;
}

/** How a target names the columns relations keep their keys in. */
export interface RelationKeyColumns {
  /** A to-one relation's, on its own type's table. */
  toOne: (field: RelationField) => string;
  /** A one-to-many's, on its target's table. */
  oneToMany: (type: string, field: RelationField) => string;
}

const keyOf = (type: string, field: RelationField, columns: RelationKeyColumns): Key[] => {
  if (field.relationKind === "manyToMany") return [];
  const oneToMany = field.relationKind === "oneToMany";
  return [
    {
      relation: `"${type}.${field.name}"`,
      location: { contentType: type, field: field.name },
      holder: oneToMany ? field.target : type,
      column: oneToMany ? columns.oneToMany(type, field) : columns.toOne(field),
      oneToMany,
    },
  ];
};

/**
 * The one-to-many relations whose key, a column of the target's rows, has no place: one to a type
 * whose table the app brings itself (`hostTypes`), and one keyed on a column another relation keeps
 * its own key in (issue #110). A one-to-many without an inverse is keyed by its holder's name, so
 * two from one type to another meet there.
 */
export const relationKeyGaps = (
  doc: IrDocument,
  columns: RelationKeyColumns,
  hostTypes: ReadonlySet<string> = new Set(),
): CapabilityGap[] => {
  const keys = doc.contentTypes.flatMap((ct) =>
    ct.fields.flatMap((f) => (f.type === "relation" ? keyOf(ct.name, f, columns) : [])),
  );
  const gap = (key: Key, message: string): CapabilityGap => ({
    feature: "relationKey",
    location: key.location,
    severity: "error",
    message,
  });
  return keys.flatMap((key, at) => {
    if (!key.oneToMany) return [];
    if (hostTypes.has(key.holder))
      return [
        gap(
          key,
          `one-to-many ${key.relation} keeps its key "${key.column}" on each "${key.holder}", a built-in type whose table the app brings itself, where no migration makes the column: declare it many-to-many, whose links have a table of their own`,
        ),
      ];
    // Each clash is reported once, by the later of two one-to-many relations.
    const other = keys.find(
      (k, i) =>
        k !== key && k.holder === key.holder && k.column === key.column && (!k.oneToMany || i < at),
    );
    return other === undefined
      ? []
      : [
          gap(
            key,
            `${other.relation} and ${key.relation} both keep their key in "${key.column}" of "${key.holder}", which one relation alone can: declare ${key.relation} from its other side, as a many-to-one on "${key.holder}" with the inverse "${key.location.field}", which names its key`,
          ),
        ];
  });
};
