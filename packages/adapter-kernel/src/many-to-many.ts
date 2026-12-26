import type { Field, IrDocument } from "@camis/ir-schema";
import { fitIdentifier } from "./identifiers";

/** Where a many-to-many relation keeps its links on a relational target. */
export interface ManyToManyTable {
  table: string;
  /** The key of the type declaring the relation, and of its target. */
  ownerKey: string;
  targetKey: string;
  /**
   * The target's place in the owner's list, and the owner's in the target's (Strapi's `*_ord`), on
   * a target that keeps the order of links.
   */
  targetOrder: string;
  ownerOrder: string;
  /**
   * The relation that keeps the two types' plain table (`post_tag`), where this one, between the
   * same two, has a table of its own; "own" for a type's relation to itself, which always has one.
   */
  apartFrom?: string;
}

const relationName = (type: string, field: Field): string => `${type}.${field.name}`;

/**
 * Each many-to-many relation's table, by its name (`Post.tags`): the types' singulars, as the
 * target spells them (`snake`), in alphabetical order for the first relation between the two in the
 * document. Any other between them has a table named for it, or the two would hold each other's
 * links, and so has a relation of a type to itself, whose target's key Strapi's `inv_` tells from
 * the holder's. An order column is named for the side whose place it keeps, beside that side's key.
 */
export const manyToManyTables = (
  doc: IrDocument,
  snake: (name: string) => string,
): Map<string, ManyToManyTable> => {
  const tables = new Map<string, ManyToManyTable>();
  const plain = new Map<string, string>();
  for (const type of doc.contentTypes) {
    for (const field of type.fields) {
      if (field.type !== "relation" || field.relationKind !== "manyToMany") continue;
      const name = relationName(type.name, field);
      const owner = snake(type.name);
      const other = snake(field.target);
      const self = owner === other;
      const target = self ? `inv_${other}` : other;
      const shared = [owner, other].sort().join("_");
      const first = self ? "own" : plain.get(shared);
      if (first === undefined) plain.set(shared, name);
      tables.set(name, {
        table:
          first === undefined
            ? shared
            : fitIdentifier(`${owner}_${other}_${snake(field.name)}_lnk`),
        ownerKey: `${owner}_id`,
        targetKey: `${target}_id`,
        targetOrder: `${target}_ord`,
        ownerOrder: `${owner}_ord`,
        ...(first === undefined ? {} : { apartFrom: first }),
      });
    }
  }
  return tables;
};

/** The table of one relation of `manyToManyTables`. */
export const manyToManyTable = (
  tables: ReadonlyMap<string, ManyToManyTable>,
  type: string,
  field: Field,
): ManyToManyTable => {
  const name = relationName(type, field);
  const table = tables.get(name);
  if (table === undefined) throw new Error(`"${name}" is no many-to-many relation`);
  return table;
};

/**
 * What a project does whose database an earlier build migrated: that build kept every relation
 * between the same two types in one table, so its links cannot be told apart, and a relation that
 * has a table of its own now finds it empty. Only the project knows whether it had both.
 */
export const sharedTableNotices = (
  tables: ReadonlyMap<string, ManyToManyTable>,
  target: {
    /** What makes the new table in an existing database. */
    after: string;
    /** The columns the target gives such a table. */
    columns: (own: ManyToManyTable) => readonly string[];
  },
): string[] =>
  [...tables].flatMap(([name, own]) => {
    if (own.apartFrom === undefined || own.apartFrom === "own") return [];
    const first = own.apartFrom;
    const { table: shared, ...kept } = tables.get(first)!;
    // Two other types' names may join to the same table's (a post tag's and a post's tag_x).
    if (![kept.ownerKey, kept.targetKey].includes(own.ownerKey)) return [];
    if (![kept.ownerKey, kept.targetKey].includes(own.targetKey)) return [];
    const columns = target.columns(own).join(", ");
    return [
      `"${name}" links the same two types as "${first}", which keeps the table ${shared} as the first of them in the document (moving or removing it there gives ${shared}, and its links, to the next); "${name}" keeps its links in ${own.table}. An earlier build kept both in ${shared}: a database that build migrated with both relations has to be given "${name}"'s links once, after ${target.after}, INSERT INTO ${own.table} (${columns}) SELECT ${columns} FROM ${shared}; then unlink from each what belongs to the other. Without it "${name}" starts empty.`,
    ];
  });
