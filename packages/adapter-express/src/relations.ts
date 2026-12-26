import {
  fitIdentifier,
  manyToManyTable,
  manyToManyTables,
  type ManyToManyTable,
} from "@camis/adapter-kernel";
import type { ContentType, IrDocument, OnDelete, RelationKind } from "@camis/ir-schema";
import { DIALECTS, type Dialect } from "./dialect";
import { expressNames, snakeColumn } from "./names";

const FOREIGN_KEY_ACTION: Record<OnDelete, string> = {
  restrict: "restrict",
  cascade: "cascade",
  setNull: "set null",
};

/** A relation's onDelete as its foreign key states it; unset, the database's own (a refusal). */
const onDeleteOption = (onDelete: OnDelete | undefined): string =>
  onDelete === undefined ? "" : `, { onDelete: "${FOREIGN_KEY_ACTION[onDelete]}" }`;

/** A many-to-many relation's table of links. */
export interface Pivot {
  table: string;
  /** Its drizzle column lines. */
  columns: string[];
  /** The foreign keys whose name the schema states, in the table's extra configuration. */
  namedKeys: string[];
}

export interface ResolvedRelations {
  fkColumns: Map<string, string[]>; // content type name → drizzle FK column lines
  relationBlocks: Map<string, string[]>; // content type name → relations() body lines
  pivots: Pivot[];
}

const push = <V>(m: Map<string, V[]>, k: string, v: V): void => {
  const a = m.get(k) ?? [];
  a.push(v);
  m.set(k, a);
};

/** A reference to its own table states its type, which Drizzle cannot infer from itself. */
const referenceTo = (dialect: Dialect, self: boolean): string =>
  self ? `(): ${DIALECTS[dialect].anyColumn}` : "()";

/** Whether a type has a relation of its own back to itself. */
export const referencesItself = (ct: ContentType): boolean =>
  ct.fields.some(
    (f) =>
      f.type === "relation" &&
      f.target === ct.name &&
      (f.relationKind === "manyToOne" || f.relationKind === "oneToOne"),
  );

const fkType = (dialect: Dialect, col: string): string =>
  dialect === "mysql" ? `int('${col}')` : `integer('${col}')`;

/** The column a one-to-many keeps its key in, on its target's table. */
export const oneToManyKeyColumn = (owner: string, inverse: string | undefined): string =>
  `${snakeColumn(inverse ?? owner.toLowerCase())}_id`;

/** The column a to-one relation keeps its key in, on its own type's table. */
export const toOneKeyColumn = (field: string): string => `${snakeColumn(field)}_id`;

/**
 * A relation's table of links. Drizzle names a key by its table, column and target, which for a
 * table named by its relation can be longer than MySQL allows and than PostgreSQL keeps, so
 * such a key is named here. A plain table's keys stay as existing databases have them, and SQLite
 * has no limit.
 */
const pivotOf = (
  dialect: Dialect,
  own: ManyToManyTable,
  ownerTable: string,
  targetTable: string,
): Pivot => {
  const pivot: Pivot = { table: own.table, columns: [], namedKeys: [] };
  for (const [column, table] of [
    [own.ownerKey, ownerTable],
    [own.targetKey, targetTable],
  ] as const) {
    const drizzleName = `${own.table}_${column}_${table}_id_fk`;
    const name = fitIdentifier(drizzleName);
    if (dialect === "sqlite" || !own.own || name === drizzleName) {
      pivot.columns.push(`  ${column}: ${fkType(dialect, column)}.references(() => ${table}.id),`);
    } else {
      pivot.columns.push(`  ${column}: ${fkType(dialect, column)},`);
      pivot.namedKeys.push(
        `  foreignKey({ name: "${name}", columns: [table.${column}], foreignColumns: [${table}.id] }),`,
      );
    }
  }
  return pivot;
};

export const resolveRelations = (doc: IrDocument, dialect: Dialect): ResolvedRelations => {
  const out: ResolvedRelations = {
    fkColumns: new Map(),
    relationBlocks: new Map(),
    pivots: [],
  };
  const byName = new Map(doc.contentTypes.map((ct) => [ct.name, ct]));
  const tables = manyToManyTables(doc, snakeColumn);

  for (const ct of doc.contentTypes) {
    for (const f of ct.fields) {
      if (f.type !== "relation") continue;
      const owner = ct.name;
      const target = f.target;
      const kind: RelationKind = f.relationKind;
      const ownerT = expressNames(byName.get(owner) as ContentType).table;
      const targetT = expressNames(byName.get(target) as ContentType).table;
      const inverse = f.inverse;

      if (kind === "manyToOne" || kind === "oneToOne") {
        const fk = toOneKeyColumn(f.name);
        const uniq = kind === "oneToOne" ? ".unique()" : "";
        push(
          out.fkColumns,
          owner,
          `  ${fk}: ${fkType(dialect, fk)}${uniq}.references(${referenceTo(dialect, owner === target)} => ${targetT}.id${onDeleteOption(f.onDelete)}),`,
        );
        push(
          out.relationBlocks,
          owner,
          `  ${f.name}: one(${targetT}, { fields: [${ownerT}.${fk}], references: [${targetT}.id] }),`,
        );
        if (inverse) {
          push(
            out.relationBlocks,
            target,
            `  ${inverse}: ${kind === "oneToOne" ? "one" : "many"}(${ownerT}),`,
          );
        }
      } else if (kind === "oneToMany") {
        const fk = oneToManyKeyColumn(owner, inverse);
        push(out.relationBlocks, owner, `  ${f.name}: many(${targetT}),`);
        push(
          out.fkColumns,
          target,
          `  ${fk}: ${fkType(dialect, fk)}.references(() => ${ownerT}.id),`,
        );
        if (inverse) {
          push(
            out.relationBlocks,
            target,
            `  ${inverse}: one(${ownerT}, { fields: [${targetT}.${fk}], references: [${ownerT}.id] }),`,
          );
        }
      } else {
        const own = manyToManyTable(tables, owner, f);
        push(out.relationBlocks, owner, `  ${f.name}: many(${own.table}),`);
        if (inverse) push(out.relationBlocks, target, `  ${inverse}: many(${own.table}),`);
        // Another relation between the two types has the table already (sharedLinkGaps).
        if (!out.pivots.some((p) => p.table === own.table))
          out.pivots.push(pivotOf(dialect, own, ownerT, targetT));
      }
    }
  }
  return out;
};
