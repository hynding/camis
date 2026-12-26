import type { StorageLayout } from "@camis/adapter-kernel";
import type { CapabilityGap, Field, IrDocument } from "@camis/ir-schema";
import { snakeColumn } from "./names";
import { oneToManyKeyColumn } from "./relations";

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

const keyOf = (type: string, field: RelationField): Key[] => {
  if (field.relationKind === "manyToMany") return [];
  const oneToMany = field.relationKind === "oneToMany";
  return [
    {
      relation: `"${type}.${field.name}"`,
      location: { contentType: type, field: field.name },
      holder: oneToMany ? field.target : type,
      column: oneToMany ? oneToManyKeyColumn(type, field) : `${snakeColumn(field.name)}_id`,
      oneToMany,
    },
  ];
};

/**
 * The one-to-many relations whose key has no place on Laravel's storage layout, where it is a
 * column of the target's rows: one to a built-in type, whose table the app brings itself, and one
 * keyed on a column another relation keeps its own key in (issue #110). A one-to-many without an
 * inverse is keyed by its holder's name, so two from one type to another meet there. Strapi's
 * storage layout keeps each in a link table.
 */
export const relationKeyGaps = (doc: IrDocument, storage: StorageLayout): CapabilityGap[] => {
  if (storage !== "laravel") return [];
  const builtins = new Set(
    doc.contentTypes.flatMap((ct) => (ct.builtin === undefined ? [] : [ct.name])),
  );
  const keys = doc.contentTypes.flatMap((ct) =>
    ct.fields.flatMap((f) => (f.type === "relation" ? keyOf(ct.name, f) : [])),
  );
  const gap = (key: Key, message: string): CapabilityGap => ({
    feature: "relationKey",
    location: key.location,
    severity: "error",
    message,
  });
  return keys.flatMap((key, at) => {
    if (!key.oneToMany) return [];
    if (builtins.has(key.holder))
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
            `${other.relation} and ${key.relation} both keep their key in "${key.column}" of "${key.holder}", which one relation alone can: give a one-to-many an inverse of its own, which names its key`,
          ),
        ];
  });
};
