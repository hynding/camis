import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { constrainedColumn, resolveRelations } from "./relations";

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
        {
          type: "relation",
          name: "tags",
          relationKind: "manyToMany",
          target: "Tag",
          inverse: "articles",
        },
      ],
    },
    { name: "Author", kind: "collection", fields: [] },
    { name: "Tag", kind: "collection", fields: [] },
  ],
  components: [],
};

describe("resolveRelations", () => {
  const r = resolveRelations(doc);
  it("emits an explicit belongsTo on the owner and FK column", () => {
    expect(
      r.methods
        .get("Article")!
        .some((m) => m.php.includes("belongsTo(Author::class, 'author_id')")),
    ).toBe(true);
    expect(
      r.fkColumns
        .get("Article")!
        .map(constrainedColumn)
        .some((c) => c === "$table->foreignId('author_id')->nullable()->constrained('authors')"),
    ).toBe(true);
    expect(
      r.formFields
        .get("Article")!
        .some((s) => s.includes("Select::make('author_id')->relationship(name: 'author'")),
    ).toBe(true);
  });
  it("synthesizes a hasMany inverse on the target", () => {
    expect(
      r.methods.get("Author")!.some((m) => m.php.includes("hasMany(Article::class, 'author_id')")),
    ).toBe(true);
  });
  it("emits a deduped pivot for manyToMany with explicit keys on both sides", () => {
    expect(r.pivots.map((p) => p.table)).toEqual(["article_tag"]);
    expect(
      r.methods
        .get("Article")!
        .some((m) =>
          m.php.includes("belongsToMany(Tag::class, 'article_tag', 'article_id', 'tag_id')"),
        ),
    ).toBe(true);
    expect(
      r.methods
        .get("Tag")!
        .some((m) =>
          m.php.includes("belongsToMany(Article::class, 'article_tag', 'tag_id', 'article_id')"),
        ),
    ).toBe(true);
  });
});

describe("resolveRelations — oneToOne and oneToMany", () => {
  const doc2: IrDocument = {
    version: 1,
    contentTypes: [
      {
        name: "Article",
        kind: "collection",
        fields: [
          {
            type: "relation",
            name: "profile",
            relationKind: "oneToOne",
            target: "Profile",
            inverse: "article",
          },
        ],
      },
      {
        name: "Author",
        kind: "collection",
        fields: [
          {
            type: "relation",
            name: "posts",
            relationKind: "oneToMany",
            target: "Post",
            inverse: "writer",
          },
        ],
      },
      { name: "Profile", kind: "collection", fields: [] },
      { name: "Post", kind: "collection", fields: [] },
    ],
    components: [],
  };
  const r = resolveRelations(doc2);

  it("oneToOne: owner belongsTo with a unique nullable FK; inverse hasOne", () => {
    expect(
      r.methods
        .get("Article")!
        .some((m) => m.php.includes("belongsTo(Profile::class, 'profile_id')")),
    ).toBe(true);
    expect(r.fkColumns.get("Article")!.map(constrainedColumn)).toContain(
      "$table->foreignId('profile_id')->nullable()->unique()->constrained('profiles')",
    );
    expect(
      r.methods.get("Profile")!.some((m) => m.php.includes("hasOne(Article::class, 'profile_id')")),
    ).toBe(true);
  });

  it("oneToOne from a type with a row per version or locale: the key is not unique", () => {
    // A draft-and-publish document's draft and published rows link the same target.
    for (const many of [
      resolveRelations(doc2, new Set(["Article"])),
      resolveRelations(doc2, new Set(), new Set(["Article"])),
    ])
      expect(many.fkColumns.get("Article")!.map(constrainedColumn)).toContain(
        "$table->foreignId('profile_id')->nullable()->constrained('profiles')",
      );
  });

  it("oneToMany: owner hasMany; FK injected on the target table; inverse belongsTo + Select on target", () => {
    expect(
      r.methods.get("Author")!.some((m) => m.php.includes("hasMany(Post::class, 'writer_id')")),
    ).toBe(true);
    expect(r.fkColumns.get("Post")!.map(constrainedColumn)).toContain(
      "$table->foreignId('writer_id')->nullable()->constrained('authors')",
    );
    expect(
      r.methods.get("Post")!.some((m) => m.php.includes("belongsTo(Author::class, 'writer_id')")),
    ).toBe(true);
    expect(
      r.formFields
        .get("Post")!
        .some((s) => s.includes("Select::make('writer_id')->relationship(name: 'writer'")),
    ).toBe(true);
  });
});

// Strapi's edit view shows a relation on both of its sides, the side holding many included, and
// links an entry from either.
describe("resolveRelations — the side holding many in the admin", () => {
  const r = resolveRelations(doc);
  const form = (name: string): string => (r.formFields.get(name) ?? []).join("\n");
  const admin = (name: string, attribute: string) =>
    r.adminRelations.get(name)?.find((a) => a.attribute === attribute);

  it("picks a many-to-one's entries on its inverse, linked one by one in the order picked", () => {
    expect(form("Author")).toContain(
      "Select::make('articles')->multiple()->relationship(name: 'articles', titleAttribute: 'id')" +
        "->loadStateFromRelationshipsUsing(fn (Select $component, $record) => $component->state(\\App\\Support\\InverseLinks::linked($record->articles())))" +
        "->saveRelationshipsUsing(fn (Select $component, $record, $state) => \\App\\Support\\InverseLinks::sync($component, $record->articles(), $state))",
    );
    expect(admin("Author", "articles")).toMatchObject({
      relation: "articles",
      component: "articles",
      multiple: true,
      kind: "oneToMany",
    });
  });

  it("names the types holding such a picker, whose save moves another type's rows", () => {
    expect([...r.inverseHolders]).toEqual(["Author"]);
  });

  it("picks a one-to-many's entries on the side that declares it", () => {
    const r2 = resolveRelations({
      version: 1,
      contentTypes: [
        {
          name: "Author",
          kind: "collection",
          fields: [{ type: "relation", name: "posts", relationKind: "oneToMany", target: "Post" }],
        },
        { name: "Post", kind: "collection", fields: [] },
      ],
      components: [],
    });
    expect(r2.formFields.get("Author")!.join("\n")).toContain(
      "Select::make('posts')->multiple()->relationship(name: 'posts', titleAttribute: 'id')",
    );
    expect(r2.adminRelations.get("Author")![0]).toMatchObject({
      attribute: "posts",
      multiple: true,
      kind: "oneToMany",
    });
  });

  it("picks a one-to-one's entry on its inverse", () => {
    const r2 = resolveRelations({
      version: 1,
      contentTypes: [
        {
          name: "Article",
          kind: "collection",
          fields: [
            {
              type: "relation",
              name: "profile",
              relationKind: "oneToOne",
              target: "Profile",
              inverse: "article",
            },
          ],
        },
        { name: "Profile", kind: "collection", fields: [] },
      ],
      components: [],
    });
    expect(r2.formFields.get("Profile")!.join("\n")).toContain(
      "Select::make('article')->relationship(name: 'article', titleAttribute: 'id')",
    );
    expect(r2.adminRelations.get("Profile")![0]).toMatchObject({
      attribute: "article",
      multiple: false,
      kind: "oneToOne",
    });
  });

  // Each side names its kind as Strapi's schema names it on that side.
  it("names each side's relation kind as that side sees it", () => {
    expect(admin("Article", "author")?.kind).toBe("manyToOne");
    expect(r.adminRelations.get("Tag")?.find((a) => a.attribute === "articles")?.kind).toBe(
      "manyToMany",
    );
  });

  it("offers a draft-and-publish target's drafts only, and keeps the published rows' links", () => {
    const versioned = resolveRelations(doc, new Set(["Article"]));
    expect(versioned.formFields.get("Author")!.join("\n")).toContain(
      "InverseLinks::linked($record->articles(), fn ($query) => $query->whereNull('published_at'))",
    );
    expect(versioned.formFields.get("Author")!.join("\\n")).toContain(
      "InverseLinks::sync($component, $record->articles(), $state, fn ($query) => $query->whereNull('published_at'))",
    );
  });
});

// Strapi's content manager labels a relation's entries by the target's main field, by default its
// first string attribute, else its id.
describe("resolveRelations — the picker's label", () => {
  const labelled: IrDocument = {
    ...doc,
    contentTypes: [
      {
        ...doc.contentTypes[0]!,
        fields: [{ type: "string", name: "title" }, ...doc.contentTypes[0]!.fields],
      },
      {
        name: "Author",
        kind: "collection",
        fields: [
          { type: "text", name: "bio" },
          { type: "string", name: "fullName" },
        ],
      },
      { name: "Tag", kind: "collection", fields: [] },
    ],
  };
  const r = resolveRelations(labelled);
  const form = (name: string): string => r.formFields.get(name)!.join("\n");
  it("labels a target by its first string field", () => {
    expect(form("Article")).toContain(
      "Select::make('author_id')->relationship(name: 'author', titleAttribute: 'full_name')",
    );
  });
  it("labels an inverse's targets by their first string field too", () => {
    expect(form("Tag")).toContain("relationship(name: 'articles', titleAttribute: 'title')");
  });
  it("labels a target without a string field by its id", () => {
    expect(form("Article")).toContain("relationship(name: 'tags', titleAttribute: 'id')");
  });
});
