import type { CapabilityGap, Field, IrDocument } from "@camis/ir-schema";

type RelationField = Extract<Field, { type: "relation" }>;

/** A relation, and the column it keeps its key in on a type's table. */
interface Key {
  relation: string;
  location: { contentType: string; field: string };
  /** The type whose rows hold the key. */
  holder: string;
  /** The type its value names an entry of. */
  names: string;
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

/** The built-in types whose table the app brings itself. */
export interface HostTypes {
  /** Each, with the columns its table has. */
  types: ReadonlyMap<string, ReadonlySet<string>>;
  /** How the project adds a key column to such a type's table itself. */
  addColumn: (column: string, holder: string, names: string) => string;
}

const keyOf = (type: string, field: RelationField, columns: RelationKeyColumns): Key[] => {
  if (field.relationKind === "manyToMany") return [];
  const oneToMany = field.relationKind === "oneToMany";
  return [
    {
      relation: `"${type}.${field.name}"`,
      location: { contentType: type, field: field.name },
      holder: oneToMany ? field.target : type,
      names: oneToMany ? type : field.target,
      column: oneToMany ? columns.oneToMany(type, field) : columns.toOne(field),
      oneToMany,
    },
  ];
};

/** What to declare in place of a one-to-many whose key's column `other` has. */
const wayOut = (key: Key, other: Key): string =>
  !other.oneToMany && other.names === key.names
    ? `if they are one relation, drop ${key.relation} and give ${other.relation} the inverse "${key.location.field}"`
    : `declare ${key.relation} from its other side, as a many-to-one on "${key.holder}" with the inverse "${key.location.field}", which names its key`;

/**
 * The one-to-many relations whose key, a column of the target's rows, has no place (issue #110).
 * One to a type whose table the app brings itself (`host`) is told how to get the column, and not
 * refused: a project may have made it in a migration of its own; but a column the table has already
 * holds something else. One keyed on a column another
 * relation keeps its own key in is refused. A one-to-many without an inverse is keyed by its
 * holder's name, so two from one type to another meet there.
 */
export const relationKeyGaps = (
  doc: IrDocument,
  columns: RelationKeyColumns,
  host?: HostTypes,
): CapabilityGap[] => {
  const keys = doc.contentTypes.flatMap((ct) =>
    ct.fields.flatMap((f) => (f.type === "relation" ? keyOf(ct.name, f, columns) : [])),
  );
  const gap = (
    { location }: Key,
    severity: CapabilityGap["severity"],
    message: string,
  ): CapabilityGap => ({ feature: "relationKey", location, severity, message });
  const lists = keys.filter((key) => key.oneToMany);
  return [
    ...lists.flatMap((key) => {
      const taken = host?.types.get(key.holder);
      if (host === undefined || taken === undefined) return [];
      if (taken.has(key.column))
        return [
          gap(
            key,
            "error",
            `one-to-many ${key.relation} would keep its key in "${key.column}" of "${key.holder}", a built-in type whose table has that column already, so each link would write over it: give it an inverse of another name, which names its key, or declare it many-to-many, whose links have a table of their own`,
          ),
        ];
      return [
        gap(
          key,
          "downgrade",
          `one-to-many ${key.relation} keeps its key "${key.column}" on each "${key.holder}", a built-in type whose table the app brings itself, where no generated migration makes the column. Declare it many-to-many, whose links have a table of their own, or ${host.addColumn(key.column, key.holder, key.names)}`,
        ),
      ];
    }),
    ...lists.flatMap((key) => {
      // Each clash is reported once, by the later of two one-to-many relations.
      const other = keys.find(
        (k) =>
          k !== key &&
          k.holder === key.holder &&
          k.column === key.column &&
          (!k.oneToMany || lists.indexOf(k) < lists.indexOf(key)),
      );
      return other === undefined
        ? []
        : [
            gap(
              key,
              "error",
              `${other.relation} and ${key.relation} both keep their key in "${key.column}" of "${key.holder}", which one relation alone can: ${wayOut(key, other)}`,
            ),
          ];
    }),
  ];
};
