import type { Component, ContentType, Field, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { userColumnsOf } from "./builtin-user";
import { filamentAdapter } from "./generate";
import { resolveRelations } from "./relations";
import { selfRelationsBundle } from "./strapi-api/__fixtures__/self-relations";

// #170: a many-to-many relation of a type to itself, and several between the same two types.
const relation = (name: string, target: string, more: object = {}): Field => ({
  type: "relation",
  name,
  relationKind: "manyToMany",
  target,
  ...more,
});
const type = (name: string, fields: Field[], more: Partial<ContentType> = {}): ContentType => ({
  name,
  kind: "collection",
  fields,
  ...more,
});
const document = (...contentTypes: ContentType[]): IrDocument => ({
  version: 1,
  components: [],
  contentTypes,
});
const generate = (
  doc: IrDocument,
  apiStyle: "laravel" | "strapi",
  storageLayout: "laravel" | "strapi" = "laravel",
) =>
  filamentAdapter.generate(
    { document: doc, roles: [] },
    { projectName: "kin", apiStyle, storageLayout },
  );
const content = (files: { path: string; content: string }[], ending: string): string =>
  files.find((f) => f.path.endsWith(ending))?.content ?? "";
const migrations = (files: { path: string }[]): string[] =>
  files.map((f) => f.path).filter((path) => path.startsWith("database/migrations/"));

describe("a many-to-many relation of a type to itself", () => {
  for (const apiStyle of ["laravel", "strapi"] as const) {
    const { files } = generate(
      document(type("Source", [relation("kin", "Source", { inverse: "kinOf" })])),
      apiStyle,
    );
    it(`names the target's side inv_, in a table of the relation's own (${apiStyle})`, () => {
      const table = content(files, "_create_source_source_kin_lnk_table.php");
      expect(table).toContain("$table->foreignId('source_id')->constrained('sources')");
      expect(table).toContain("$table->foreignId('inv_source_id')->constrained('sources')");
      expect(table.match(/foreignId\('source_id'\)/g)).toHaveLength(1);
    });
    it(`reads each side by its own key (${apiStyle})`, () => {
      const model = content(files, "app/Models/Source.php");
      expect(model).toContain(
        "public function kin(): BelongsToMany\n    {\n        return $this->belongsToMany(Source::class, 'source_source_kin_lnk', 'source_id', 'inv_source_id')",
      );
      expect(model).toContain(
        "public function kinOf(): BelongsToMany\n    {\n        return $this->belongsToMany(Source::class, 'source_source_kin_lnk', 'inv_source_id', 'source_id')",
      );
    });
  }

  it("keeps the link order of both sides on the Strapi API style", () => {
    const { files } = generate(
      document(type("Source", [relation("kin", "Source", { inverse: "kinOf" })])),
      "strapi",
    );
    const table = content(files, "_create_source_source_kin_lnk_table.php");
    expect(table).toContain("$table->double('inv_source_ord')->nullable()");
    expect(table).toContain("$table->double('source_ord')->nullable()");
    // The table has its order columns from the start: no later migration adds them again.
    expect(content(files, "_add_link_order_columns.php")).not.toContain("source_source_kin_lnk");
    expect(content(files, "app/Models/Source.php").match(/StrapiLinkPivot::class/g)).toHaveLength(
      2,
    );
    const serializer = content(files, "app/Http/Serializers/SourceSerializer.php");
    expect(serializer).toMatch(
      /'kin' => .*'order' => 'inv_source_ord', 'inverseOrder' => 'source_ord'/,
    );
    expect(serializer).toMatch(
      /'kinOf' => .*'order' => 'source_ord', 'inverseOrder' => 'inv_source_ord'/,
    );
  });

  it("gives two of them a table each", () => {
    const resolved = resolveRelations(
      document(type("Source", [relation("kin", "Source"), relation("peers", "Source")])),
    );
    expect(resolved.pivots.map((p) => p.table)).toEqual([
      "source_source_kin_lnk",
      "source_source_peers_lnk",
    ]);
  });
});

describe("the table of a type's relation to itself", () => {
  it("has the holder's key first, and order columns on the Strapi API style alone", () => {
    const doc = document(type("Source", [relation("kin", "Source")]));
    const columns = (apiStyle: "laravel" | "strapi"): string[] =>
      [
        ...content(generate(doc, apiStyle).files, "_source_source_kin_lnk_table.php").matchAll(
          /\$table->\w+\('(\w+)'/g,
        ),
      ].map((m) => m[1]!);
    expect(columns("laravel")).toEqual(["source_id", "inv_source_id"]);
    expect(columns("strapi")).toEqual([
      "source_id",
      "inv_source_id",
      "inv_source_ord",
      "source_ord",
    ]);
  });

  // Databases have run it under this name: another would run it again on the table that is there.
  it("comes with a migration whose name never changes", () => {
    const { files } = generate(document(type("Source", [relation("kin", "Source")])), "strapi");
    expect(migrations(files)).toContain(
      "database/migrations/0001_01_03_000002_create_source_source_kin_lnk_table.php",
    );
  });

  // `migrate` knows a migration by its name: one renumbered runs again on the tables there are.
  it("moves no other migration's number, a component's tables' included", () => {
    const holding = (...fields: Field[]): IrDocument => ({
      ...document(
        type("Source", [
          { type: "component", name: "cards", component: "Card", repeatable: true } as Field,
          relation("tags", "Tag"),
          ...fields,
        ]),
        type("Tag", []),
      ),
      components: [
        { name: "Card", fields: [relation("related", "Tag")] as unknown as Component["fields"] },
      ],
    });
    const before = migrations(generate(holding(), "strapi").files);
    const after = migrations(generate(holding(relation("kin", "Source")), "strapi").files);
    expect(before.some((path) => path.endsWith("_create_sources_cards_table.php"))).toBe(true);
    expect(after.filter((path) => !path.includes("source_source_kin_lnk"))).toEqual(before);
  });
});

describe("several many-to-many relations between the same two types", () => {
  const first = relation("tags", "Tag", { inverse: "posts" });
  const second = relation("featured", "Tag", { inverse: "featuredIn" });
  const several = document(type("Post", [first, second]), type("Tag", []));
  const one = document(type("Post", [first]), type("Tag", []));

  for (const apiStyle of ["laravel", "strapi"] as const) {
    it(`keep their links in the one table they had, and the build says so (${apiStyle})`, () => {
      const { files, gaps, notices } = generate(several, apiStyle);
      const post = content(files, "app/Models/Post.php");
      expect(
        post.match(/belongsToMany\(Tag::class, 'post_tag', 'post_id', 'tag_id'\)/g),
      ).toHaveLength(2);
      expect(migrations(files)).toEqual(migrations(generate(one, apiStyle).files));
      expect(notices).toBeUndefined();
      expect(gaps.gaps.filter((g) => g.feature === "sharedLinks")).toEqual([
        {
          feature: "sharedLinks",
          location: { contentType: "Post", field: "featured" },
          severity: "downgrade",
          message: expect.stringMatching(/"Post\.tags" and "Post\.featured" .*"post_tag"/),
        },
      ]);
      expect(generate(one, apiStyle).gaps.gaps.map((g) => g.feature)).not.toContain("sharedLinks");
    });
  }

  it("keep links of their own on Strapi's storage", () => {
    const features = generate(several, "strapi", "strapi").gaps.gaps.map((g) => g.feature);
    expect(features).not.toContain("sharedLinks");
  });

  it("orders the plain table's keys as its name does", () => {
    const { pivots } = resolveRelations(
      document(type("Post", [relation("notes", "PostArea")]), type("PostArea", [])),
    );
    expect(pivots).toEqual([
      {
        table: "post_post_area",
        leftTable: "posts",
        rightTable: "post_areas",
        leftFk: "post_id",
        rightFk: "post_area_id",
      },
    ]);
  });

  it("orders them so too where the type declaring the relation comes second", () => {
    const { pivots } = resolveRelations(
      document(type("Tag", [relation("posts", "Post")]), type("Post", [])),
    );
    expect(pivots.map((p) => [p.table, p.leftFk, p.rightFk])).toEqual([
      ["post_tag", "post_id", "tag_id"],
    ]);
  });

  it("creates the pivot of a single relation as before", () => {
    const { files } = generate(one, "strapi");
    expect(content(files, "_create_post_tag_table.php")).not.toContain("_ord");
    expect(content(files, "_add_link_order_columns.php")).toContain("Schema::table('post_tag'");
  });
});

describe("a one-to-many whose key has no place (#110)", () => {
  const list = (name: string, target: string, inverse?: string): Field =>
    ({
      type: "relation",
      name,
      relationKind: "oneToMany",
      target,
      ...(inverse === undefined ? {} : { inverse }),
    }) as Field;
  const user = type("User", [{ type: "email", name: "email" }], { builtin: "user" });
  const keyGaps = (doc: IrDocument, apiStyle: "laravel" | "strapi") =>
    generate(doc, apiStyle).gaps.gaps.filter((g) => g.feature === "relationKey");

  for (const apiStyle of ["laravel", "strapi"] as const) {
    it(`says which column one to the built-in user needs, and in which migration (${apiStyle})`, () => {
      const gaps = keyGaps(document(user, type("Note", [list("owners", "User", "foo")])), apiStyle);
      expect(gaps).toEqual([
        {
          feature: "relationKey",
          location: { contentType: "Note", field: "owners" },
          severity: "downgrade",
          message: expect.stringContaining('"foo_id"'),
        },
      ]);
      expect(gaps[0]!.message).toContain("protected/database/migrations");
      expect(gaps[0]!.message).toContain(
        "Schema::table('users', fn (Blueprint $table) => $table->foreignId('foo_id')->nullable()->constrained('notes')->nullOnDelete());",
      );
    });

    it(`refuses two that key on one column, naming both (${apiStyle})`, () => {
      const tag = type("Tag", [{ type: "string", name: "title" }]);
      const gaps = keyGaps(
        document(type("Document", [list("a", "Tag"), list("b", "Tag")]), tag),
        apiStyle,
      );
      expect(gaps.map((g) => g.location)).toEqual([{ contentType: "Document", field: "b" }]);
      expect(gaps[0]!.severity).toBe("error");
      expect(gaps[0]!.message).toContain('"Document.a"');
      expect(gaps[0]!.message).toContain('"Document.b"');
      expect(gaps[0]!.message).toContain('"document_id"');
      // Strapi takes this one too: a one-to-many with an inverse it does not (issue #108).
      expect(gaps[0]!.message).toContain('many-to-one on "Tag" with the inverse "b"');
      expect(
        keyGaps(
          document(type("Document", [list("a", "Tag", "of"), list("b", "Tag")]), tag),
          apiStyle,
        ),
      ).toEqual([]);
    });

    it(`refuses one keyed on a to-one relation's column (${apiStyle})`, () => {
      const tag = type("Tag", [relation("document", "Document", { relationKind: "manyToOne" })]);
      expect(
        keyGaps(document(type("Document", [list("a", "Tag")]), tag), apiStyle).map(
          (g) => g.location,
        ),
      ).toEqual([{ contentType: "Document", field: "a" }]);
    });
  }

  // Strapi's users have a documentId, stock Laravel's none: there the project can add the column.
  it("refuses one keyed on a column the style's users have, and only that", () => {
    const severities = (apiStyle: "laravel" | "strapi", name: string, inverse?: string) =>
      keyGaps(document(user, type(name, [list("owners", "User", inverse)])), apiStyle).map(
        (g) => g.severity,
      );
    expect(severities("strapi", "Document")).toEqual(["error"]);
    expect(severities("strapi", "Note", "document")).toEqual(["error"]);
    expect(severities("strapi", "Document", "paper")).toEqual(["downgrade"]);
    expect(severities("laravel", "Document")).toEqual(["downgrade"]);
    expect(severities("laravel", "Note", "document")).toEqual(["downgrade"]);
  });

  it("knows every column the generated migrations give the users", () => {
    for (const apiStyle of ["laravel", "strapi"] as const) {
      const { files } = filamentAdapter.generate(selfRelationsBundle, {
        projectName: "kin",
        apiStyle,
      });
      const added = files
        .filter((f) => f.path.startsWith("database/migrations/"))
        .flatMap((f) => f.content.split("Schema::table('users'").slice(1))
        .flatMap((body) => [
          ...body
            .split("public function down")[0]!
            .matchAll(/\$table->(?!drop|index|unique)\w+\('(\w+)'/g),
        ])
        .map((m) => m[1]!);
      if (apiStyle === "strapi") expect(added).toContain("document_id");
      for (const column of added) expect(userColumnsOf(apiStyle)).toContain(column);
    }
    expect(userColumnsOf("laravel")).toContain("remember_token");
  });

  it("leaves Strapi's own storage alone, which keeps each in a link table", () => {
    const doc = document(user, type("Note", [list("owners", "User")]));
    expect(
      generate(doc, "strapi", "strapi").gaps.gaps.filter((g) => g.feature === "relationKey"),
    ).toEqual([]);
  });
});

describe("the self-relations fixture", () => {
  it("creates no table with a column twice", () => {
    for (const apiStyle of ["laravel", "strapi"] as const) {
      const { files } = filamentAdapter.generate(selfRelationsBundle, {
        projectName: "kin",
        apiStyle,
      });
      for (const file of files.filter((f) => f.path.startsWith("database/migrations/"))) {
        for (const body of file.content.split("Schema::create(").slice(1)) {
          const columns = [...body.matchAll(/\$table->(?:foreignId|double|string)\('(\w+)'/g)].map(
            (m) => m[1],
          );
          expect(new Set(columns).size, `${file.path}: ${columns.join(", ")}`).toBe(columns.length);
        }
      }
    }
  });
});

describe("a relation table's name that is taken", () => {
  const clashes = (doc: IrDocument): string[] =>
    generate(doc, "strapi")
      .gaps.gaps.filter((g) => g.feature === "relationTable")
      .map((g) => `${g.severity} ${g.location.contentType}.${g.location.field}: ${g.message}`);

  it("is an error by another relation, a type's table or a component's", () => {
    const a = (...fields: Field[]) => type("A", fields);
    expect(clashes(document(a(relation("aA", "A"), relation("a_a", "A"))))).toHaveLength(1);
    const kin = a(relation("kin", "A"));
    expect(clashes(document(kin, type("B", [], { names: { plural: "a_a_kin_lnk" } })))).toEqual([
      expect.stringContaining("error A.kin: "),
    ]);
    expect(clashes(document(kin))).toEqual([]);
  });

  it("is an error by a component's own link table", () => {
    const doc: IrDocument = {
      version: 1,
      components: [{ name: "Kin", fields: [relation("x", "B")] as Component["fields"] }],
      contentTypes: [
        type("A", [relation("kin_x", "A")]),
        type(
          "Ab",
          [{ type: "component", name: "kin", component: "Kin", repeatable: false } as Field],
          {
            names: { plural: "a_a" },
          },
        ),
        type("B", []),
      ],
    };
    expect(clashes(doc)).toHaveLength(1);
  });
});

describe("a component's items in a table a relation would take", () => {
  it("is an error", () => {
    const doc: IrDocument = {
      ...document(
        type("A", [relation("kin", "A")]),
        type(
          "Ab",
          [{ type: "component", name: "kin_lnk", component: "C", repeatable: true } as Field],
          {
            names: { plural: "a_a" },
          },
        ),
      ),
      components: [{ name: "C", fields: [{ type: "string", name: "x" }] }],
    };
    expect(
      generate(doc, "strapi").gaps.gaps.filter((g) => g.feature === "relationTable"),
    ).toMatchObject([{ severity: "error", location: { contentType: "A", field: "kin" } }]);
  });
});

describe("DEPLOY.md on a type's relations to itself", () => {
  it("says that two sides declared apart are two relations, and what renaming one loses", () => {
    const deploy = (doc: IrDocument) => content(generate(doc, "laravel").files, "DEPLOY.md");
    const itself = deploy(document(type("Source", [relation("kin", "Source")])));
    expect(itself).toContain("`source_source_kin_lnk`");
    expect(itself).toMatch(/`inverse`/);
    expect(itself).toMatch(/[Rr]enam/);
    expect(
      deploy(document(type("Post", [relation("tags", "Tag")]), type("Tag", []))),
    ).not.toContain("to itself");
  });
});
