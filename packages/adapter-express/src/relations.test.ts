import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { resolveRelations } from "./relations";

const doc: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "Article",
      kind: "collection",
      fields: [
        {
          type: "relation",
          name: "author",
          relationKind: "manyToOne",
          target: "Author",
          inverse: "articles",
        },
      ],
    },
    { name: "Author", kind: "collection", fields: [] },
  ],
  components: [],
};

describe("resolveRelations (express, sqlite)", () => {
  const r = resolveRelations(doc, "sqlite");
  it("owner gets an FK column referencing the target id", () => {
    expect(
      r.fkColumns
        .get("Article")!
        .some((c) => c.includes("author_id: integer('author_id').references(() => authors.id)")),
    ).toBe(true);
  });
  it("emits relations() blocks for owner (one) and target (many)", () => {
    expect(r.relationBlocks.get("Article")!.some((b) => b.includes("one(authors"))).toBe(true);
    expect(r.relationBlocks.get("Author")!.some((b) => b.includes("many(articles"))).toBe(true);
  });
});

// #100: a relation's onDelete is its foreign key's: the database deletes or empties the linking
// rows, or refuses the delete (409), in the one statement that deletes the linked row. A cascade
// deletes them whatever the caller's grants on them, as the option states.
describe("onDelete on the Express target", () => {
  const stating = (onDelete: string) =>
    resolveRelations(
      {
        ...doc,
        contentTypes: doc.contentTypes.map((ct) =>
          ct.name === "Article"
            ? { ...ct, fields: ct.fields.map((f) => ({ ...f, onDelete })) }
            : ct,
        ),
      } as IrDocument,
      "sqlite",
    ).fkColumns.get("Article")!;
  it.each([
    ["cascade", "cascade"],
    ["restrict", "restrict"],
    ["setNull", "set null"],
  ])("states onDelete: %s on the foreign key", (onDelete, action) => {
    expect(stating(onDelete)).toContain(
      `  author_id: integer('author_id').references(() => authors.id, { onDelete: "${action}" }),`,
    );
  });
});
