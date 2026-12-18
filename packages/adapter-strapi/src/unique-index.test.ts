import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "./generate";

// Strapi checks a unique attribute in its validation alone, so two requests at once can both store
// the same value (#131). Where one row holds each entry (no draft and publish, no locales), the
// column carries a unique index, which Strapi's schema sync creates from the attribute's `column`.
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Client",
        kind: "collection",
        fields: [
          { type: "string", name: "apiKey", unique: true },
          { type: "string", name: "name" },
          { type: "component", name: "contact", component: "Contact", repeatable: false },
        ],
      },
      {
        name: "Post",
        kind: "collection",
        options: { draftPublish: true },
        fields: [{ type: "uid", name: "slug", unique: true }],
      },
      {
        name: "Page",
        kind: "collection",
        options: { localized: true },
        fields: [{ type: "string", name: "path", unique: true }],
      },
    ],
    components: [{ name: "Contact", fields: [{ type: "email", name: "email", unique: true }] }],
  },
  roles: [],
};

const result = strapiAdapter.generate(bundle, { projectName: "keys" });
const attributes = (type: string): Record<string, Record<string, unknown>> =>
  (
    JSON.parse(
      result.files.find((f) => f.path === `src/api/${type}/content-types/${type}/schema.json`)!
        .content,
    ) as { attributes: Record<string, Record<string, unknown>> }
  ).attributes;

describe("a unique field on Strapi", () => {
  it("has a unique index where one row holds each entry", () => {
    expect(attributes("client").apiKey).toEqual({
      type: "string",
      unique: true,
      column: { unique: true },
    });
    expect(attributes("client").name).toEqual({ type: "string" });
  });

  // Strapi keeps a text in a TEXT column, on which MySQL refuses a key without a prefix length
  // (ER 1170) and PostgreSQL refuses a value larger than its btree entry holds (#128).
  it("has none on a text, and says so", () => {
    const notes = strapiAdapter.generate(
      {
        document: {
          version: 1,
          contentTypes: [
            {
              name: "Note",
              kind: "collection",
              fields: [
                { type: "text", name: "note", unique: true },
                { type: "richText", name: "body", unique: true },
              ],
            },
          ],
          components: [],
        },
        roles: [],
      },
      { projectName: "notes" },
    );
    const schema = JSON.parse(
      notes.files.find((f) => f.path === "src/api/note/content-types/note/schema.json")!.content,
    ) as { attributes: Record<string, unknown> };
    expect(schema.attributes.note).toEqual({ type: "text", unique: true });
    expect(schema.attributes.body).toEqual({ type: "richtext", unique: true });
    const gaps = notes.gaps.gaps.filter((g) => g.feature === "uniqueIndex");
    expect(gaps.map((g) => g.location)).toEqual([
      { contentType: "Note", field: "note" },
      { contentType: "Note", field: "body" },
    ]);
    const gap = gaps[0];
    expect(gap?.message).toContain("a text column, which a unique index cannot hold whole");
  });

  // A draft and its published version, or each locale's row, hold the same value by design.
  it("has none where an entry has several rows, or in a component, and says so", () => {
    expect(attributes("post").slug).not.toHaveProperty("column");
    expect(attributes("page").path).not.toHaveProperty("column");
    const gaps = result.gaps.gaps.filter((g) => g.feature === "uniqueIndex");
    expect(gaps.map((g) => [g.location, g.severity])).toEqual([
      [{ contentType: "Post", field: "slug" }, "downgrade"],
      [{ contentType: "Page", field: "path" }, "downgrade"],
      [{ component: "Contact", field: "email" }, "downgrade"],
    ]);
    expect(gaps[0]!.message).toContain("two requests at once");
  });

  // Strapi creates the index as it starts; an existing project whose rows already repeat a value
  // would not start. That is a step of the upgrade, not a gap: a notice of the build says it.
  it("says, for each column it indexes, that rows repeating a value must be fixed first", () => {
    expect(result.gaps.gaps.filter((g) => g.feature === "uniqueIndexExistingRows")).toEqual([]);
    expect(result.notices).toEqual([
      'Strapi creates a unique index on "apiKey" of Client as it starts, which fails, and stops Strapi starting, while rows already repeat a value: on an existing project, find and fix them first',
    ]);
  });
});
