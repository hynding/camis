import type { ContentType, Field, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import type { Dialect } from "./dialect";
import { expressAdapterFor } from "./generate";

// #170 and #110 on the Express target: relations whose table, or whose key, had another's name.
const relation = (name: string, relationKind: string, target: string, inverse?: string): Field =>
  ({
    type: "relation",
    name,
    relationKind,
    target,
    ...(inverse === undefined ? {} : { inverse }),
  }) as Field;
const type = (name: string, fields: Field[], more: Partial<ContentType> = {}): ContentType => ({
  name,
  kind: "collection",
  fields,
  ...more,
});
const generate = (
  contentTypes: ContentType[],
  dialect: Dialect = "sqlite",
  components: IrDocument["components"] = [],
) => {
  const document: IrDocument = { version: 1, components, contentTypes };
  const result = expressAdapterFor(dialect).generate(
    { document, roles: [] },
    { projectName: "kin" },
  );
  const schema = result.files.find((f) => f.path === "src/db/schema.ts")!.content;
  /** One exported declaration of the schema. */
  const table = (name: string): string =>
    schema
      .trimEnd()
      .split("\n\n")
      .find((block) => block.startsWith(`export const ${name} = `)) ?? "";
  return {
    ...result,
    schema,
    table,
    keys: result.gaps.gaps.filter((g) => g.feature === "relationKey"),
  };
};
const dialects = [
  ["sqlite", "integer"],
  ["mysql", "int"],
  ["pgsql", "integer"],
] as const;

describe("a many-to-many relation of a type to itself on the Express target", () => {
  it.each(dialects)("has a table of its own with a key for each side (%s)", (dialect, integer) => {
    const { schema, table } = generate(
      [type("Source", [relation("kin", "manyToMany", "Source", "kinOf")])],
      dialect,
    );
    expect(table("source_source_kin_lnk")).toContain(
      [
        `  source_id: ${integer}('source_id').references(() => sources.id),`,
        `  inv_source_id: ${integer}('inv_source_id').references(() => sources.id),`,
      ].join("\n"),
    );
    expect(table("sourcesRelations")).toContain("  kin: many(source_source_kin_lnk),");
    expect(table("sourcesRelations")).toContain("  kinOf: many(source_source_kin_lnk),");
    expect(schema).not.toContain("source_source ");
  });

  // Drizzle names a key by its table, column and target; MySQL refuses one over 64 characters.
  it.each(["mysql", "pgsql"] as const)("names a key no database would hold (%s)", (dialect) => {
    const session = [
      type("ActivitySession", [relation("related", "manyToMany", "ActivitySession")]),
    ];
    const { schema, table } = generate(session, dialect);
    const own = table("activity_session_activity_session_related_lnk");
    const names = [...own.matchAll(/foreignKey\(\{ name: "(\w+)", columns: \[table\.(\w+)\]/g)];
    expect(names.map((m) => m[2])).toEqual(["activity_session_id", "inv_activity_session_id"]);
    for (const [, name] of names) expect(name!.length).toBeLessThanOrEqual(63);
    expect(own).not.toContain(".references(");
    expect(schema).toMatch(/^import \{[^}]*\bforeignKey\b/m);
    expect(generate(session).schema).not.toContain("foreignKey");
  });

  // PostgreSQL cut such a name short in the databases there are: another would change their key.
  it("leaves the keys of two types' plain table to Drizzle, however long their names", () => {
    const { schema, table } = generate(
      [
        type("ActivitySession", [relation("guides", "manyToMany", "CertifiedMountainGuide")]),
        type("CertifiedMountainGuide", [{ type: "string", name: "title" }]),
      ],
      "pgsql",
    );
    expect(table("activity_session_certified_mountain_guide")).toContain(
      "certified_mountain_guide_id: integer('certified_mountain_guide_id').references(() => certified_mountain_guides.id),",
    );
    expect(schema).not.toContain("foreignKey");
  });
});

describe("several many-to-many relations between two types on the Express target", () => {
  const tags = relation("tags", "manyToMany", "Tag", "posts");
  const featured = relation("featured", "manyToMany", "Tag", "featuredIn");
  const tag = type("Tag", [{ type: "string", name: "title" }]);

  it("keep their links in the one table they had, and the build says so", () => {
    const one = generate([type("Post", [tags]), tag]);
    const two = generate([type("Post", [tags, featured]), tag]);
    expect(two.table("post_tag")).toBe(one.table("post_tag"));
    expect(two.table("postsRelations")).toContain("  tags: many(post_tag),");
    expect(two.table("postsRelations")).toContain("  featured: many(post_tag),");
    expect(two.schema.match(/sqliteTable\("post_tag/g)).toHaveLength(1);
    expect(two.notices).toBeUndefined();
    const shared = ({ gaps }: typeof one) => gaps.gaps.filter((g) => g.feature === "sharedLinks");
    expect(shared(one)).toEqual([]);
    expect(shared(two)).toEqual([
      {
        feature: "sharedLinks",
        location: { contentType: "Post", field: "featured" },
        severity: "downgrade",
        message: expect.stringMatching(/"Post\.tags" and "Post\.featured" .*"post_tag"/),
      },
    ]);
  });

  it("refuses a relation's table that is another's, a type's or a component's", () => {
    const clashes = (types: ContentType[], components: IrDocument["components"] = []) =>
      generate(types, "sqlite", components).gaps.gaps.filter((g) => g.feature === "relationTable");
    const kin = type("A", [relation("kin", "manyToMany", "A")]);
    expect(clashes([kin])).toEqual([]);
    expect(clashes([kin, type("B", [], { names: { plural: "a_a_kin_lnk" } })])).toMatchObject([
      { severity: "error", location: { contentType: "A", field: "kin" } },
    ]);
    const named = (field: object) => type("Ab", [field as Field], { names: { plural: "a_a" } });
    const items = { type: "component", name: "kin_lnk", component: "C", repeatable: true };
    const item = { name: "C", fields: [{ type: "string", name: "x" } as const] };
    expect(clashes([kin, named(items)], [item])).toHaveLength(1);
    const linked = { type: "polymorphicRelation", name: "kin_lnk", targets: ["A"] };
    expect(clashes([kin, named({ ...linked, many: true })])).toHaveLength(1);
    expect(clashes([kin, named({ ...linked, many: false })])).toEqual([]);
    const both = [relation("aA", "manyToMany", "A"), relation("a_a", "manyToMany", "A")];
    expect(clashes([type("A", both)])).toHaveLength(1);
  });
});

describe("one-to-many keys on the Express target (#110)", () => {
  const tag = type("Tag", [{ type: "string", name: "title" }]);

  it("refuses two that key on one column, naming both", () => {
    const lists = [relation("a", "oneToMany", "Tag"), relation("b", "oneToMany", "Tag")];
    const { keys } = generate([type("Document", lists), tag]);
    expect(keys).toEqual([
      {
        feature: "relationKey",
        location: { contentType: "Document", field: "b" },
        severity: "error",
        message: expect.stringMatching(/"Document\.a" and "Document\.b" .*"document_id" of "Tag"/),
      },
    ]);
    lists[0] = relation("a", "oneToMany", "Tag", "of");
    expect(generate([type("Document", lists), tag]).keys).toEqual([]);
  });

  it("reads the key as the schema names it, the holder's name in lower case", () => {
    const note = type("PostArea", [relation("notes", "oneToMany", "Note")]);
    const to = (name: string) => type("Note", [relation(name, "manyToOne", "PostArea")]);
    expect(generate([note, to("postarea")]).keys).toHaveLength(1);
    expect(generate([note, to("postArea")]).keys).toEqual([]);
  });

  // The Express target makes the users' table itself, a plain one: the key has its place there.
  it("keeps the key of one to the built-in user on the users' table", () => {
    const user = type("User", [{ type: "email", name: "email" }], { builtin: "user" });
    const { keys, table } = generate([
      user,
      type("Note", [relation("owners", "oneToMany", "User", "foo")]),
    ]);
    expect(keys).toEqual([]);
    expect(table("users")).toContain("foo_id: integer('foo_id').references(() => notes.id)");
  });
});
