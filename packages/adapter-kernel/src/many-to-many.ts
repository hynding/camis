import type { CapabilityGap, Field, IrDocument } from "@camis/ir-schema";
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
  /** The relation's own table, of a type to itself; the others' is their two types'. */
  own: boolean;
  /** The relation, as a gap names it. */
  location: { contentType: string; field: string };
}

const relationName = (type: string, field: Field): string => `${type}.${field.name}`;

/**
 * Each many-to-many relation's table, by its name (`Post.tags`): the types' singulars, as the
 * target spells them (`snake`), in alphabetical order. A relation of a type to itself has a table
 * named by its own field, never by what is declared beside it, or a change there would hand its
 * links to another; its target's key Strapi's `inv_` tells from the holder's. An order column is
 * named for the side whose place it keeps, beside that side's key.
 */
export const manyToManyTables = (
  doc: IrDocument,
  snake: (name: string) => string,
): Map<string, ManyToManyTable> =>
  new Map(
    doc.contentTypes.flatMap((type) =>
      type.fields.flatMap((field): [string, ManyToManyTable][] => {
        if (field.type !== "relation" || field.relationKind !== "manyToMany") return [];
        const owner = snake(type.name);
        const other = snake(field.target);
        const own = owner === other;
        const target = own ? `inv_${other}` : other;
        const table = {
          table: own
            ? fitIdentifier(`${owner}_${other}_${snake(field.name)}_lnk`)
            : [owner, other].sort().join("_"),
          ownerKey: `${owner}_id`,
          targetKey: `${target}_id`,
          targetOrder: `${target}_ord`,
          ownerOrder: `${owner}_ord`,
          own,
          location: { contentType: type.name, field: field.name },
        };
        return [[relationName(type.name, field), table]];
      }),
    ),
  );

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

const keysOf = (table: ManyToManyTable): string => [table.ownerKey, table.targetKey].sort().join();

/** Each relation with the first one before it that has the same table. */
const sharing = (
  tables: ReadonlyMap<string, ManyToManyTable>,
): { name: string; table: ManyToManyTable; first: string; same: boolean }[] => {
  const firsts = new Map<string, [string, ManyToManyTable]>();
  return [...tables].flatMap(([name, table]) => {
    const first = firsts.get(table.table);
    if (first === undefined) {
      firsts.set(table.table, [name, table]);
      return [];
    }
    const same = !table.own && keysOf(first[1]) === keysOf(table);
    return [{ name, table, first: first[0], same }];
  });
};

/** The relations between two types that read and write the links of another between the same two. */
export const sharedLinkGaps = (tables: ReadonlyMap<string, ManyToManyTable>): CapabilityGap[] =>
  sharing(tables)
    .filter(({ same }) => same)
    .map(({ name, table, first }) => ({
      feature: "sharedLinks",
      location: table.location,
      severity: "downgrade",
      message: `"${first}" and "${name}" link the same two types and keep their links in one table, "${table.table}": each reads and writes the other's links. If they are two sides of one relation, declare one with an "inverse" and drop the other`,
    }));

/**
 * The relations whose table's name is taken: by a relation whose names spell the same one, or by
 * another of the app's tables (`others`, each with what it is).
 */
export const tableClashGaps = (
  tables: ReadonlyMap<string, ManyToManyTable>,
  others: ReadonlyMap<string, string>,
): CapabilityGap[] => {
  const gap = (table: ManyToManyTable, message: string): CapabilityGap => ({
    feature: "relationTable",
    location: table.location,
    severity: "error",
    message: `${message}: rename a relation or a type`,
  });
  const repeated = new Set(sharing(tables).map(({ name }) => name));
  return [
    ...[...tables].flatMap(([name, table]) => {
      const other = repeated.has(name) ? undefined : others.get(table.table);
      return other === undefined
        ? []
        : [
            gap(
              table,
              `"${name}" keeps its links in the table "${table.table}", which is ${other}'s`,
            ),
          ];
    }),
    ...sharing(tables)
      .filter(({ same }) => !same)
      .map(({ name, table, first }) =>
        gap(table, `"${first}" and "${name}" would both keep their links in "${table.table}"`),
      ),
  ];
};
