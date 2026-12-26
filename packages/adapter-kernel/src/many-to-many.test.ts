import type { ContentType, Field, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { fitIdentifier } from "./identifiers";
import { manyToManyTable, manyToManyTables, sharedLinkGaps, tableClashGaps } from "./many-to-many";

// #170: the names every relational target gives a many-to-many relation's table and keys.
const relation = (name: string, target: string): Field => ({
  type: "relation",
  name,
  relationKind: "manyToMany",
  target,
});
const type = (name: string, ...fields: Field[]): ContentType => ({
  name,
  kind: "collection",
  fields,
});
const document = (...contentTypes: ContentType[]): IrDocument => ({
  version: 1,
  components: [],
  contentTypes,
});
const snake = (name: string): string => name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();

describe("manyToManyTables", () => {
  const tablesOf = (...types: ContentType[]) =>
    Object.fromEntries(
      [...manyToManyTables(document(...types), snake)].map(([name, t]) => [name, t.table]),
    );

  it("gives every relation between two types their one table, in any order", () => {
    const post = type("Post", relation("tags", "Tag"), relation("topTags", "Tag"));
    const tag = type("Tag", relation("pinned", "Post"));
    const shared = {
      "Post.tags": "post_tag",
      "Post.topTags": "post_tag",
      "Tag.pinned": "post_tag",
    };
    expect(tablesOf(post, tag)).toEqual(shared);
    expect(tablesOf(tag, post)).toEqual(shared);
  });

  it("names a relation of a type to itself by its own field, whatever stands beside it", () => {
    const [kin, peers, tags] = [
      relation("kin", "Source"),
      relation("peers", "Source"),
      relation("tags", "Tag"),
    ];
    const alone = tablesOf(type("Source", kin));
    expect(alone).toEqual({ "Source.kin": "source_source_kin_lnk" });
    for (const fields of [
      [peers, kin],
      [kin, peers],
      [tags, peers, kin],
      [kin, tags],
    ])
      expect(tablesOf(type("Source", ...fields), type("Tag"))).toMatchObject(alone);
  });

  it("tells the two sides of a type's relation to itself apart", () => {
    const kin = relation("kin", "Source");
    expect(
      manyToManyTable(manyToManyTables(document(type("Source", kin)), snake), "Source", kin),
    ).toEqual({
      table: "source_source_kin_lnk",
      ownerKey: "source_id",
      targetKey: "inv_source_id",
      targetOrder: "inv_source_ord",
      ownerOrder: "source_ord",
      own: true,
      location: { contentType: "Source", field: "kin" },
    });
  });

  it("cuts a table's name no database holds", () => {
    const name = "aRelationWhoseNameIsLongerThanAnyTableNameMayBeOnMySqlOrPostgreSql";
    const table = tablesOf(type("Source", relation(name, "Source")))[`Source.${name}`]!;
    expect(table).toHaveLength(63);
    expect(table).toBe(fitIdentifier(`source_source_${snake(name)}_lnk`));
  });

  it("refuses a relation that is none of them", () => {
    expect(() => manyToManyTable(new Map(), "Source", relation("kin", "Source"))).toThrow(
      '"Source.kin" is no many-to-many relation',
    );
  });
});

describe("sharedLinkGaps", () => {
  const gaps = (...types: ContentType[]) =>
    sharedLinkGaps(manyToManyTables(document(...types), snake));

  it("names each relation that reads another's links, that other and the table", () => {
    const post = type("Post", relation("tags", "Tag"), relation("top", "Tag"));
    const found = gaps(post, type("Tag", relation("pinned", "Post")));
    expect(found.map((g) => g.location)).toEqual([
      { contentType: "Post", field: "top" },
      { contentType: "Tag", field: "pinned" },
    ]);
    expect(found[0]).toMatchObject({ feature: "sharedLinks", severity: "downgrade" });
    expect(found[0]!.message).toMatch(/"Post\.tags" and "Post\.top" .*"post_tag".*"inverse"/);
  });

  it("says nothing of one relation, nor of a type's relations to itself", () => {
    const source = type("Source", relation("kin", "Source"), relation("peers", "Source"));
    expect(gaps(source, type("Post", relation("tags", "Tag")), type("Tag"))).toEqual([]);
  });
});

describe("tableClashGaps", () => {
  const clashes = (types: ContentType[], others: [string, string][] = []) =>
    tableClashGaps(manyToManyTables(document(...types), snake), new Map(others));

  it("refuses two relations whose names spell one table", () => {
    const a = type("A", relation("aA", "A"), relation("a_a", "A"));
    expect(clashes([a])).toEqual([
      {
        feature: "relationTable",
        location: { contentType: "A", field: "a_a" },
        severity: "error",
        message: expect.stringMatching(/"A\.aA" and "A\.a_a".*"a_a_a_a_lnk"/),
      },
    ]);
  });

  it("refuses two pairs of types whose names join alike", () => {
    const post = type("Post", relation("vaults", "TagVault"));
    const postTag = type("PostTag", relation("vaults", "Vault"));
    expect(clashes([post, postTag, type("TagVault"), type("Vault")])).toMatchObject([
      { severity: "error", location: { contentType: "PostTag", field: "vaults" } },
    ]);
  });

  it("refuses a table that is something else's, and leaves shared links to their own gap", () => {
    const post = type("Post", relation("tags", "Tag"), relation("top", "Tag"));
    expect(clashes([post, type("Tag")])).toEqual([]);
    expect(clashes([post, type("Tag")], [["post_tag", '"PostTag"']])).toMatchObject([
      {
        location: { contentType: "Post", field: "tags" },
        message: expect.stringContaining('"PostTag"'),
      },
    ]);
  });
});

describe("fitIdentifier", () => {
  it("keeps a name a database holds, and cuts a longer one to a name of its own", () => {
    expect(fitIdentifier("a".repeat(63))).toBe("a".repeat(63));
    const [one, other] = [fitIdentifier(`${"a".repeat(63)}b`), fitIdentifier(`${"a".repeat(63)}c`)];
    expect(one).toHaveLength(63);
    expect(one).not.toBe(other);
  });
});
