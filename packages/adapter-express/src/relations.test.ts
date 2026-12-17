import { describe, expect, it } from "vitest";
import type { ContentType, IrDocument } from "@camis/ir-schema";
import { resolveRelations } from "./relations";
import { emitSchemaFile } from "./schema";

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

// A relation back to its own type (a task's parent): Drizzle needs the reference's type stated, or
// the table's type refers to itself and the project does not typecheck.
describe("a relation to the type itself on the Express target", () => {
  const task = {
    name: "Task",
    kind: "collection",
    fields: [
      { type: "string", name: "title" },
      { type: "relation", name: "parent", relationKind: "manyToOne", target: "Task" },
    ],
  } as ContentType;
  const selfDoc = { version: 1, contentTypes: [task], components: [] } as IrDocument;
  it.each([
    ["sqlite", "AnySQLiteColumn", "integer"],
    ["pgsql", "AnyPgColumn", "integer"],
    ["mysql", "AnyMySqlColumn", "int"],
  ] as const)("states the reference's type (%s)", (dialect, any, column) => {
    const rel = resolveRelations(selfDoc, dialect);
    expect(rel.fkColumns.get("Task")).toEqual([
      `  parent_id: ${column}('parent_id').references((): ${any} => tasks.id),`,
    ]);
    expect(emitSchemaFile([task], dialect, rel)).toMatch(
      new RegExp(`^import \\{[^}]*\\btype ${any}\\b[^}]*\\} from "drizzle-orm/`, "m"),
    );
  });
});
