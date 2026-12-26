import type { ContentType, Field, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { fitIdentifier } from "./identifiers";
import { manyToManyTable, manyToManyTables, sharedTableNotices } from "./many-to-many";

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
  it("keeps the plain table for the first relation between two types, whichever declares it", () => {
    const post = type("Post", relation("tags", "Tag"), relation("topTags", "Tag"));
    const tag = type("Tag", relation("pinned", "Post"));
    const tables = (doc: IrDocument) =>
      Object.fromEntries([...manyToManyTables(doc, snake)].map(([name, t]) => [name, t.table]));
    expect(tables(document(post, tag))).toEqual({
      "Post.tags": "post_tag",
      "Post.topTags": "post_tag_top_tags_lnk",
      "Tag.pinned": "tag_post_pinned_lnk",
    });
    expect(tables(document(tag, post))).toEqual({
      "Tag.pinned": "post_tag",
      "Post.tags": "post_tag_tags_lnk",
      "Post.topTags": "post_tag_top_tags_lnk",
    });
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
      apartFrom: "own",
    });
  });

  it("refuses a relation that is none of them", () => {
    expect(() => manyToManyTable(new Map(), "Source", relation("kin", "Source"))).toThrow(
      '"Source.kin" is no many-to-many relation',
    );
  });
});

describe("sharedTableNotices", () => {
  it("names the step before the statement and the columns the target keeps", () => {
    const doc = document(
      type("Post", relation("tags", "Tag"), relation("top", "Tag")),
      type("Tag"),
    );
    const [notice, ...more] = sharedTableNotices(manyToManyTables(doc, snake), {
      after: "npm run db:push",
      columns: (own) => [own.ownerKey, own.targetKey],
    });
    expect(more).toEqual([]);
    expect(notice).toContain(
      "once, after npm run db:push, INSERT INTO post_tag_top_lnk (post_id, tag_id) SELECT post_id, tag_id FROM post_tag;",
    );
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
