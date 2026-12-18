import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JSON_BYTES_VECTORS, JSON_STORED_VECTORS } from "@camis/adapter-kernel";
import type { ContentType } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import { blog } from "./__fixtures__/blog";
import { expressAdapterFor } from "./generate";
import { emitRoutes } from "./routes";
import type { Dialect } from "./dialect";

// A value of the wrong type for its column reached the database (#128): better-sqlite3 refuses to
// bind an object or a boolean (500), PostgreSQL refuses a NUL in text (500), and MySQL and
// PostgreSQL stored an object as "[object Object]". Each write path checks every value it writes
// against its column's kind first, answering 400, and hands a date to Drizzle as the column takes it.
const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

type ValueKind = string | readonly string[] | { readonly maxBytes: number };
type ReadValues = (
  body: Record<string, unknown>,
  kinds: Record<string, ValueKind>,
) => { values: Record<string, unknown> } | { error: string };

const generated = (bundle: IrBundle, path: string, dialect: Dialect): string => {
  const file = expressAdapterFor(dialect)
    .generate(bundle, { projectName: "values" })
    .files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`${path} is not generated`);
  return file.content;
};

let dir = "";
const readValues: Partial<Record<Dialect, ReadValues>> = {};

beforeAll(async () => {
  dir = await mkdtemp(join(PACKAGE, ".generated-values-"));
  for (const dialect of ["sqlite", "pgsql", "mysql"] as const) {
    await writeFile(join(dir, `${dialect}.ts`), generated(blog, "src/values.ts", dialect));
    readValues[dialect] = (
      (await import(join(dir, `${dialect}.ts`))) as { readValues: ReadValues }
    ).readValues;
  }
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const KINDS: Record<string, ValueKind> = {
  title: "string",
  count: "integer",
  big: "bigInteger",
  ratio: "number",
  price: "decimal",
  open: "boolean",
  kind: ["a", "b"],
  day: "date",
  at: "time",
  when: "instant",
  meta: "json",
  settings: { maxBytes: 16 },
  author_id: "id",
};

describe("readValues, the generated check of a body's values", () => {
  it.each([
    [{ title: { a: 1 } }, "title must be a string"],
    [{ title: true }, "title must be a string"],
    [{ title: ["x"] }, "title must be a string"],
    [{ title: "a\u0000b" }, "title must not hold a NUL character"],
    [{ count: "7" }, "count must be a whole number from -2147483648 to 2147483647"],
    [{ count: 1.5 }, "count must be a whole number from -2147483648 to 2147483647"],
    [{ count: 2147483648 }, "count must be a whole number from -2147483648 to 2147483647"],
    [{ big: 2 ** 53 }, "big must be a whole number a double holds exactly"],
    [{ ratio: "0.5" }, "ratio must be a number"],
    [{ price: "1e3" }, "price must be a decimal number"],
    [{ price: {} }, "price must be a decimal number"],
    [{ open: "yes" }, "open must be true or false"],
    [{ kind: "c" }, "kind must be one of a, b"],
    [{ day: 5 }, "day must be a date written YYYY-MM-DD"],
    [{ day: "2026-02-30" }, "day must be a date written YYYY-MM-DD"],
    [{ at: "25:00" }, "at must be a time written HH:MM or HH:MM:SS"],
    [{ when: "yesterday" }, "when must be a date and time in ISO 8601"],
    [{ meta: { note: "a\u0000b" } }, "meta must not hold a NUL character"],
    [{ settings: { a: "a\u0000b" } }, "settings must not hold a NUL character"],
    // {"note":"éééééééé"}: 10 bytes of syntax and key, 16 of two-byte characters.
    [{ settings: { note: "é".repeat(8) } }, "settings must be at most 16 bytes as JSON"],
    [{ author_id: 999_999_999_999 }, "author_id must be the id of an entry"],
    [{ author_id: "1" }, "author_id must be the id of an entry"],
  ] as const)("refuses %j: %s", (body, error) => {
    for (const dialect of ["sqlite", "pgsql", "mysql"] as const)
      expect(readValues[dialect]!(body, KINDS)).toEqual({ error });
  });

  it("takes every value of its kind, and null for any", () => {
    const body = {
      title: "hello",
      count: -3,
      big: 9007199254740991,
      ratio: 0.5,
      price: "12.50",
      open: false,
      kind: "b",
      at: "08:30",
      meta: { list: [1, "two", null] },
      author_id: 7,
    };
    for (const dialect of ["sqlite", "pgsql", "mysql"] as const) {
      expect(readValues[dialect]!(body, KINDS)).toEqual({ values: body });
      const nulls = Object.fromEntries(Object.keys(KINDS).map((k) => [k, null]));
      expect(readValues[dialect]!(nulls, KINDS)).toEqual({ values: nulls });
    }
    expect(readValues.pgsql!({ price: 12.5 }, KINDS)).toEqual({ values: { price: 12.5 } });
  });

  it("hands a date and time to Drizzle as a Date, and a date as each database's column takes it", () => {
    const when = readValues.pgsql!({ when: "2026-01-02T03:04:05.000Z" }, KINDS) as {
      values: Record<string, unknown>;
    };
    expect(when.values.when).toEqual(new Date("2026-01-02T03:04:05.000Z"));
    // SQLite keeps a date as a timestamp, which Drizzle takes as a Date; MySQL and PostgreSQL
    // keep it as a date, which Drizzle takes as the string.
    expect(readValues.sqlite!({ day: "2026-01-02" }, KINDS)).toEqual({
      values: { day: new Date("2026-01-02T00:00:00.000Z") },
    });
    expect(readValues.pgsql!({ day: "2026-01-02" }, KINDS)).toEqual({
      values: { day: "2026-01-02" },
    });
    expect(readValues.mysql!({ day: "2026-01-02" }, KINDS)).toEqual({
      values: { day: "2026-01-02" },
    });
  });

  it("takes a bounded json value whose UTF-8 JSON is within its bound, counting bytes, not characters", () => {
    for (const dialect of ["sqlite", "pgsql", "mysql"] as const) {
      // {"a":"éééé"}: 8 bytes of syntax and key, 8 of two-byte characters.
      expect(readValues[dialect]!({ settings: { a: "éééé" } }, KINDS)).toEqual({
        values: { settings: { a: "éééé" } },
      });
      expect(readValues[dialect]!({ settings: { a: "ééééé" } }, KINDS)).toEqual({
        error: "settings must be at most 16 bytes as JSON",
      });
    }
  });

  // A number past a double is taken, and stored as JSON.stringify writes it (null), as Strapi does.
  it("stores a json value as the shared vectors store it", () => {
    for (const dialect of ["sqlite", "pgsql", "mysql"] as const)
      for (const { json, stored } of JSON_STORED_VECTORS) {
        const read = readValues[dialect]!(
          { settings: JSON.parse(json) },
          {
            settings: { maxBytes: 64 },
          },
        );
        expect("values" in read && JSON.stringify(read.values.settings), json).toBe(stored);
      }
  });

  // The Strapi API style's validator counts the same vectors under PHP.
  it("counts a bounded json value as the shared vectors do", () => {
    for (const dialect of ["sqlite", "pgsql", "mysql"] as const)
      for (const { json, bytes } of JSON_BYTES_VECTORS) {
        const settings: unknown = JSON.parse(json);
        expect(readValues[dialect]!({ settings }, { settings: { maxBytes: bytes } }), json).toEqual(
          {
            values: { settings },
          },
        );
        expect(
          readValues[dialect]!({ settings }, { settings: { maxBytes: bytes - 1 } }),
          json,
        ).toEqual({
          error: `settings must be at most ${bytes - 1} bytes as JSON`,
        });
      }
  });

  it("leaves a key it has no kind for as it is", () => {
    expect(readValues.sqlite!({ other: { a: 1 } }, KINDS)).toEqual({ values: { other: { a: 1 } } });
  });
});

describe("each write path checks the values it writes", () => {
  const post = {
    name: "Post",
    kind: "collection",
    fields: [
      { type: "string", name: "title" },
      { type: "integer", name: "count" },
      { type: "bigInteger", name: "big" },
      { type: "float", name: "ratio" },
      { type: "decimal", name: "price" },
      { type: "boolean", name: "open" },
      { type: "enumeration", name: "kind", values: ["a", "b"] },
      { type: "date", name: "day" },
      { type: "time", name: "at" },
      { type: "dateTime", name: "when" },
      { type: "timestamp", name: "stamp" },
      { type: "json", name: "meta" },
      { type: "json", name: "settings", maxBytes: 4096 },
      { type: "media", name: "cover" },
      { type: "text", name: "body" },
    ],
  } as unknown as ContentType;

  it("states each writable column's kind", () => {
    expect(emitRoutes(post, ["author_id"])).toContain(
      `const VALUES: Record<string, ValueKind> = { title: "string", count: "integer", big: "bigInteger", ratio: "number", price: "decimal", open: "boolean", kind: ["a", "b"], day: "date", at: "time", when: "instant", stamp: "instant", meta: "json", settings: { maxBytes: 4096 }, cover: "string", body: "string", author_id: "id" };`,
    );
  });

  it.each([false, true])(
    "refuses a body holding a wrong value with 400 (secured: %s)",
    (secured) => {
      const routes = emitRoutes(post, ["author_id"], { secured });
      expect(routes).toContain(`import { readValues, type ValueKind } from "../values";`);
      expect(routes.match(/readValues\(/g)?.length).toBe(2);
      expect(routes).toContain(
        `  if ("error" in read) {\n    res.status(400).json({ error: read.error });`,
      );
    },
  );
});
