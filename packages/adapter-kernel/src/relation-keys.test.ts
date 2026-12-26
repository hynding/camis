import type { Field, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { relationKeyGaps } from "./relation-keys";

// #110: the one-to-many relations whose key has no place, or another relation's.
const relation = (name: string, relationKind: string, target: string, inverse?: string): Field =>
  ({
    type: "relation",
    name,
    relationKind,
    target,
    ...(inverse === undefined ? {} : { inverse }),
  }) as Field;
const gaps = (types: Record<string, Field[]>, host = false) => {
  const document: IrDocument = {
    version: 1,
    components: [],
    contentTypes: Object.entries(types).map(([name, fields]) => ({
      name,
      kind: "collection",
      fields,
    })),
  };
  return relationKeyGaps(
    document,
    {
      toOne: (field) => `${field.name}_id`,
      oneToMany: (type, field) => `${field.inverse ?? type.toLowerCase()}_id`,
    },
    host
      ? {
          types: new Map([["User", new Set(["id", "document_id"])]]),
          addColumn: (column, holder, names) => `<${column} on ${holder} to ${names}>`,
        }
      : undefined,
  );
};

describe("relationKeyGaps", () => {
  it("lets two types each hold a key of one name", () => {
    const lists = [relation("a", "oneToMany", "Tag"), relation("b", "oneToMany", "Label")];
    expect(gaps({ Document: lists, Tag: [], Label: [] })).toEqual([]);
  });

  it("counts no many-to-many relation, which keeps its links in a table", () => {
    const tag = [relation("document", "manyToMany", "Document")];
    expect(gaps({ Document: [relation("a", "oneToMany", "Tag")], Tag: tag })).toEqual([]);
    const both = [relation("a", "oneToMany", "Tag"), relation("b", "manyToMany", "Tag")];
    expect(gaps({ Document: both, Tag: [] })).toEqual([]);
  });

  it("refuses two lists on one column, and says how to give the second a key", () => {
    const lists = [relation("a", "oneToMany", "Tag"), relation("b", "oneToMany", "Tag")];
    expect(gaps({ Document: lists, Tag: [] })).toEqual([
      {
        feature: "relationKey",
        location: { contentType: "Document", field: "b" },
        severity: "error",
        message: expect.stringContaining('many-to-one on "Tag" with the inverse "b"'),
      },
    ]);
  });

  it("tells one relation declared from both its sides to be declared once", () => {
    const found = gaps({
      Author: [relation("posts", "oneToMany", "Post", "author")],
      Post: [relation("author", "manyToOne", "Author")],
    });
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(
      'drop "Author.posts" and give "Post.author" the inverse "posts"',
    );
    // The column's name alone does not make it the other side: this one leads elsewhere.
    const elsewhere = gaps({
      Author: [relation("posts", "oneToMany", "Post", "author")],
      Post: [relation("author", "manyToOne", "Editor")],
      Editor: [],
    });
    expect(elsewhere[0]!.message).toContain('many-to-one on "Post" with the inverse "posts"');
  });

  // A project may have made the column itself, in a migration of its own: it is not stopped.
  it("says what a key on a table the app brings itself needs", () => {
    const note = [relation("owners", "oneToMany", "User", "note")];
    expect(gaps({ Note: note, User: [] })).toEqual([]);
    expect(gaps({ Note: note, User: [] }, true)).toEqual([
      {
        feature: "relationKey",
        location: { contentType: "Note", field: "owners" },
        severity: "downgrade",
        message: expect.stringMatching(/"note_id".*many-to-many.*<note_id on User to Note>/),
      },
    ]);
  });

  // The project cannot add it, and the relation would write over what the app keeps there.
  it("refuses a key that is a column such a table has already", () => {
    const refused = [
      {
        feature: "relationKey",
        location: { contentType: "Document", field: "owners" },
        severity: "error",
        message: expect.stringMatching(/"document_id" of "User".*already.*inverse.*many-to-many/),
      },
    ];
    const owners = (inverse?: string) => [relation("owners", "oneToMany", "User", inverse)];
    expect(gaps({ Document: owners(), User: [] }, true)).toEqual(refused);
    expect(gaps({ Document: owners("document"), User: [] }, true)).toEqual(refused);
    expect(gaps({ Document: owners("paper"), User: [] }, true)).toMatchObject([
      { severity: "downgrade" },
    ]);
  });

  it("refuses two lists on one column of such a table too", () => {
    const lists = [relation("a", "oneToMany", "User"), relation("b", "oneToMany", "User")];
    expect(gaps({ Note: lists, User: [] }, true).map((g) => g.severity)).toEqual([
      "downgrade",
      "downgrade",
      "error",
    ]);
  });
});
