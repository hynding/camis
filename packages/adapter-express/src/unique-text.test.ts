import { describe, expect, it } from "vitest";
import type { ContentType, Field } from "@camis/ir-schema";
import { column } from "./fields";
import { expressStringLengthGaps } from "./string-length-gaps";
import { maxLengths } from "./lengths";

// MySQL refuses a key on a TEXT column without a prefix length (ER 1170), and PostgreSQL a value
// larger than its btree entry holds: a unique text is a varchar an index holds there (#128).
const text = (field: Partial<Field>): Field => ({ type: "text", name: "body", ...field }) as Field;

describe("Express target: a unique text (#128)", () => {
  it.each(["mysql", "pgsql"] as const)(
    "is a %s varchar no longer than an index entry holds",
    (dialect) => {
      expect(column(dialect, text({ unique: true })).drizzle).toBe(
        "varchar('body', { length: 673 }).unique()",
      );
      expect(column(dialect, text({ type: "richText", unique: true, maxLength: 90 })).drizzle).toBe(
        "varchar('body', { length: 90 }).unique()",
      );
    },
  );

  it("stays a text on SQLite, which indexes any length", () => {
    expect(column("sqlite", text({ unique: true })).drizzle).toBe("text('body').unique()");
  });

  it("refuses a longer value than the varchar holds before writing it", () => {
    const ct = {
      name: "Note",
      kind: "collection",
      fields: [text({ unique: true })],
    } as ContentType;
    expect(maxLengths(ct, [], "mysql")).toEqual([["body", 673]]);
    expect(maxLengths(ct, [], "sqlite")).toEqual([]);
  });

  it("reports it, located, on MySQL and PostgreSQL", () => {
    const doc = {
      version: 1,
      contentTypes: [{ name: "Note", kind: "collection", fields: [text({ unique: true })] }],
      components: [],
    } as never;
    expect(expressStringLengthGaps(doc, "sqlite")).toEqual([]);
    expect(expressStringLengthGaps(doc, "pgsql")).toEqual([
      {
        feature: "uniqueText",
        location: { contentType: "Note", field: "body" },
        severity: "downgrade",
        message:
          '"body" is a unique text with no bound, longer than a unique index holds (a PostgreSQL btree entry holds 2704 bytes with 12 of headers, 673 characters at up to 4 bytes a character); the Drizzle schema keeps it in a varchar(673), and the API refuses a value longer than 673 characters',
      },
    ]);
  });
});
