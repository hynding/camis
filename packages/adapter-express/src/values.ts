import { withMarker, type GeneratedFile } from "@camis/adapter-kernel";
import type { ContentType, Field } from "@camis/ir-schema";
import type { Dialect } from "./dialect";
import { isSupportedField } from "./fields";
import { snakeColumn } from "./names";

/**
 * A writable column's kind, as the generated `src/values.ts` checks it; a list is an enumeration's
 * values, and `maxBytes` a json field's bound.
 */
export type ValueKind = string | readonly string[] | { readonly maxBytes: number };

const KIND_OF: Record<string, string> = {
  string: "string",
  text: "string",
  richText: "string",
  email: "string",
  uid: "string",
  color: "string",
  media: "string",
  integer: "integer",
  bigInteger: "bigInteger",
  float: "number",
  decimal: "decimal",
  boolean: "boolean",
  date: "date",
  time: "time",
  dateTime: "instant",
  timestamp: "instant",
  json: "json",
};

const kindOf = (field: Field): ValueKind | undefined => {
  if (field.type === "enumeration") return field.values;
  if (field.type === "json" && field.maxBytes !== undefined) return { maxBytes: field.maxBytes };
  return KIND_OF[field.type];
};

/** Each writable column's kind, its owning relations' id columns (`fkColumns`) included. */
export const valueKinds = (
  ct: ContentType,
  fkColumns: readonly string[],
  aiColumns: readonly string[] = [],
): [string, ValueKind][] => [
  ...ct.fields.flatMap((field): [string, ValueKind][] => {
    const kind = isSupportedField(field.type) ? kindOf(field) : undefined;
    const column = snakeColumn(field.name);
    return kind === undefined || aiColumns.includes(column) ? [] : [[column, kind]];
  }),
  ...fkColumns.map((column): [string, ValueKind] => [column, "id"]),
];

const literal = (kind: ValueKind): string => {
  if (typeof kind === "string") return JSON.stringify(kind);
  if ("maxBytes" in kind) return `{ maxBytes: ${kind.maxBytes} }`;
  return `[${kind.map((v) => JSON.stringify(v)).join(", ")}]`;
};

/** A router's `VALUES` constant. */
export const valuesConstant = (kinds: readonly [string, ValueKind][]): string =>
  `\n/** Each writable column's kind, which every write checks its value against (\`src/values.ts\`). */\nconst VALUES: Record<string, ValueKind> = { ${kinds.map(([c, k]) => `${c}: ${literal(k)}`).join(", ")} };\n`;

// SQLite keeps a date as a timestamp (Drizzle's integer in timestamp mode), which takes a Date;
// MySQL and PostgreSQL keep a date column, which Drizzle takes as its string.
const dateValue = (dialect: Dialect): string =>
  dialect === "sqlite" ? "new Date(`${value}T00:00:00.000Z`)" : "value";

const VALUES = (dialect: Dialect): string => `/**
 * A writable column's kind: \`string\` (no NUL, which PostgreSQL's text refuses), \`integer\` (an
 * int's range), \`bigInteger\` (what a double holds exactly), \`number\`, \`decimal\` (a number or its
 * digits), \`boolean\`, \`date\` (YYYY-MM-DD), \`time\` (HH:MM or HH:MM:SS), \`instant\` (ISO 8601 with an offset),
 * \`json\` (no NUL in any string), \`id\` (an entry's id), an enumeration's values, or a json
 * value bounded by \`maxBytes\`, the most bytes its JSON takes in UTF-8.
 */
export type ValueKind = string | readonly string[] | { readonly maxBytes: number };

const MAX_ID = 2147483647;
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;
const DATE = /^(\\d{4})-(\\d{2})-(\\d{2})$/;
const TIME = /^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d{1,6})?)?$/;
// An offset is required: without one, Date reads the time in the server's own zone.
const INSTANT = /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,9})?)?(Z|[+-]\\d{2}:\\d{2})$/;
const DECIMAL = /^[+-]?(\\d+(\\.\\d*)?|\\.\\d+)$/;

const holdsNul = (value: unknown): boolean => {
  if (typeof value === "string") return value.includes("\\u0000");
  if (Array.isArray(value)) return value.some(holdsNul);
  if (value !== null && typeof value === "object")
    return Object.entries(value).some(([key, inner]) => key.includes("\\u0000") || holdsNul(inner));
  return false;
};

const isDate = (value: string): boolean => {
  const parts = DATE.exec(value);
  if (parts === null) return false;
  const day = new Date(\`\${value}T00:00:00.000Z\`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
};

/** The value as its column takes it, or the error for a value that is not of its kind. */
const read = (column: string, kind: ValueKind, value: unknown): { value: unknown } | { error: string } => {
  if (value === null) return { value };
  if (typeof kind === "object" && "maxBytes" in kind) {
    if (holdsNul(value)) return { error: \`\${column} must not hold a NUL character\` };
    return Buffer.byteLength(JSON.stringify(value), "utf8") > kind.maxBytes
      ? { error: \`\${column} must be at most \${kind.maxBytes} bytes as JSON\` }
      : { value };
  }
  if (typeof kind !== "string")
    return typeof value === "string" && kind.includes(value)
      ? { value }
      : { error: \`\${column} must be one of \${kind.join(", ")}\` };
  switch (kind) {
    case "string":
      if (typeof value !== "string") return { error: \`\${column} must be a string\` };
      return holdsNul(value) ? { error: \`\${column} must not hold a NUL character\` } : { value };
    case "integer":
      return typeof value === "number" && Number.isInteger(value) && value >= INT_MIN && value <= INT_MAX
        ? { value }
        : { error: \`\${column} must be a whole number from \${INT_MIN} to \${INT_MAX}\` };
    case "bigInteger":
      return typeof value === "number" && Number.isSafeInteger(value)
        ? { value }
        : { error: \`\${column} must be a whole number a double holds exactly\` };
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        ? { value }
        : { error: \`\${column} must be a number\` };
    case "decimal":
      return (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && DECIMAL.test(value))
        ? { value }
        : { error: \`\${column} must be a decimal number\` };
    case "boolean":
      return typeof value === "boolean" ? { value } : { error: \`\${column} must be true or false\` };
    case "date":
      return typeof value === "string" && isDate(value)
        ? { value: ${dateValue(dialect)} }
        : { error: \`\${column} must be a date written YYYY-MM-DD\` };
    case "time":
      return typeof value === "string" && TIME.test(value)
        ? { value }
        : { error: \`\${column} must be a time written HH:MM or HH:MM:SS\` };
    case "instant": {
      if (value instanceof Date && !Number.isNaN(value.getTime())) return { value };
      const instant = typeof value === "string" && INSTANT.test(value) ? new Date(value) : null;
      return instant !== null && !Number.isNaN(instant.getTime())
        ? { value: instant }
        : { error: \`\${column} must be a date and time in ISO 8601\` };
    }
    case "json":
      return holdsNul(value) ? { error: \`\${column} must not hold a NUL character\` } : { value };
    case "id":
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ID
        ? { value }
        : { error: \`\${column} must be the id of an entry\` };
    default:
      return { value };
  }
};

/**
 * The first of the keys a write may not send that the body holds, or null: a field the server
 * alone writes, or in an update one a client gives only when creating its entry.
 */
export const invalidKey = (body: unknown, keys: readonly string[]): string | null =>
  body !== null && typeof body === "object"
    ? (keys.find((key) => Object.prototype.hasOwnProperty.call(body, key)) ?? null)
    : null;

/**
 * The body with each value as its column takes it, or the error for the first value that is not
 * of its column's kind: a write checks it before the database sees it, so a wrong value is the
 * client's error (400) on every database rather than a failure or a value stored as another.
 */
export const readValues = (
  body: Record<string, unknown>,
  kinds: Record<string, ValueKind>,
): { values: Record<string, unknown> } | { error: string } => {
  const values: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(body)) {
    const kind = Object.prototype.hasOwnProperty.call(kinds, column) ? kinds[column] : undefined;
    if (kind === undefined) {
      values[column] = value;
      continue;
    }
    const result = read(column, kind, value);
    if ("error" in result) return result;
    values[column] = result.value;
  }
  return { values };
};
`;

export const valuesFile = (dialect: Dialect): GeneratedFile => ({
  path: "src/values.ts",
  content: withMarker(VALUES(dialect)),
});
