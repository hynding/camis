import { describe, expect, it } from "vitest";
import type { Field } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import { emitField } from "./fields";
import { filamentAdapter } from "./generate";

// MySQL refuses a key on a TEXT column without a prefix length (ER 1170), and PostgreSQL a value
// larger than its btree entry holds (2,704 bytes): a unique text or rich text is kept in a string
// column an index holds, 673 characters at most (#128).
const text = (field: Partial<Field>): Field => ({ type: "text", name: "body", ...field }) as Field;

describe("a unique text on the Filament target (#128)", () => {
  it("migrates as a string column an index holds, of its bound where an index holds that", () => {
    expect(emitField(text({ unique: true })).migration).toBe(
      "$table->string('body', 673)->nullable()->unique()",
    );
    expect(emitField(text({ unique: true, maxLength: 100 })).migration).toBe(
      "$table->string('body', 100)->nullable()->unique()",
    );
    expect(emitField(text({ type: "richText", unique: true })).migration).toBe(
      "$table->string('body', 673)->nullable()->unique()",
    );
    expect(emitField(text({})).migration).toBe("$table->longText('body')->nullable()");
  });

  it("refuses a value longer than its column holds as invalid", () => {
    expect(emitField(text({ unique: true })).maxLength).toBe(673);
    expect(emitField(text({ unique: true, maxLength: 5000 })).maxLength).toBe(673);
    expect(emitField(text({ unique: true, maxLength: 100 })).maxLength).toBe(100);
  });

  it("reports, located, each unique text whose values the column cuts short", () => {
    const bundle: IrBundle = {
      document: {
        version: 1,
        contentTypes: [
          {
            name: "Note",
            kind: "collection",
            fields: [
              { type: "text", name: "body", unique: true },
              { type: "text", name: "short", unique: true, maxLength: 200 },
            ],
          },
        ],
        components: [],
      },
      roles: [],
    };
    const gaps = filamentAdapter
      .generate(bundle, { projectName: "notes" })
      .gaps.gaps.filter((g) => g.feature === "uniqueText");
    expect(gaps).toEqual([
      {
        feature: "uniqueText",
        location: { contentType: "Note", field: "body" },
        severity: "downgrade",
        message:
          '"body" is a unique text with no bound, longer than a unique index holds (a PostgreSQL btree entry holds 2704 bytes with 12 of headers, 673 characters at up to 4 bytes a character); the migration keeps it in a VARCHAR(673) on every database, and a value longer than 673 characters is refused as invalid',
      },
    ]);
  });
});
