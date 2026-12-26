import { fitIdentifier } from "@camis/adapter-kernel";

/**
 * The name Laravel gives a key or index (`table_columns_suffix`) when it fits; otherwise a name
 * that does, cut short and ended with a hash of the whole so two long ones stay apart. Null means
 * Laravel's own name fits, so the migration need not name it.
 */
export const indexName = (
  table: string,
  columns: readonly string[],
  suffix: "foreign" | "unique",
): string | null => {
  const name = `${table}_${columns.join("_")}_${suffix}`.replace(/[-.]/g, "_").toLowerCase();
  const fit = fitIdentifier(name);
  return fit === name ? null : fit;
};

/** `->constrained('target')`, naming the key when Laravel's name would not fit. */
export const constrainedTo = (table: string, column: string, target: string): string => {
  const name = indexName(table, [column], "foreign");
  return name === null
    ? `->constrained('${target}')`
    : `->constrained('${target}', indexName: '${name}')`;
};

/** `$table->unique([...])`, naming the index when Laravel's name would not fit. */
export const uniqueOn = (table: string, columns: readonly string[]): string => {
  const name = indexName(table, columns, "unique");
  const list = `[${columns.map((c) => `'${c}'`).join(", ")}]`;
  return name === null ? `$table->unique(${list})` : `$table->unique(${list}, '${name}')`;
};
