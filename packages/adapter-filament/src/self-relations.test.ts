import type { ContentType, Field, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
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

describe("several many-to-many relations between the same two types", () => {
  const tag = type("Tag", [relation("pinned", "Post")]);
  const first = relation("tags", "Tag", { inverse: "posts" });
  const second = relation("featured", "Tag", { inverse: "featuredIn" });
  const several = document(type("Post", [first, second]), tag);
  const one = document(type("Post", [first]), type("Tag", []));

  for (const apiStyle of ["laravel", "strapi"] as const) {
    const { files, notices } = generate(several, apiStyle);
    it(`keeps the first one's table and gives each other its own (${apiStyle})`, () => {
      const post = content(files, "app/Models/Post.php");
      expect(post).toContain("belongsToMany(Tag::class, 'post_tag', 'post_id', 'tag_id')");
      expect(post).toContain(
        "belongsToMany(Tag::class, 'post_tag_featured_lnk', 'post_id', 'tag_id')",
      );
      const model = content(files, "app/Models/Tag.php");
      expect(model).toContain("belongsToMany(Post::class, 'post_tag', 'tag_id', 'post_id')");
      expect(model).toContain(
        "belongsToMany(Post::class, 'post_tag_featured_lnk', 'tag_id', 'post_id')",
      );
      expect(model).toContain(
        "belongsToMany(Post::class, 'tag_post_pinned_lnk', 'tag_id', 'post_id')",
      );
    });

    // A database an earlier build migrated has run every migration of the single relation: one
    // renumbered would run again, and fail on the table that is there.
    it(`renames no migration of the project with one (${apiStyle})`, () => {
      const names = migrations(files);
      for (const name of migrations(generate(one, apiStyle).files)) expect(names).toContain(name);
      const before = names.filter((name) => !name.endsWith("_lnk_table.php"));
      expect(before).toEqual(migrations(generate(one, apiStyle).files));
    });

    it(`says how an existing database's links are told apart (${apiStyle})`, () => {
      const columns =
        apiStyle === "strapi" ? "post_id, tag_id, post_ord, tag_ord" : "post_id, tag_id";
      expect(notices).toContainEqual(
        expect.stringContaining(
          `INSERT INTO post_tag_featured_lnk (${columns}) SELECT ${columns} FROM post_tag;`,
        ),
      );
      expect(generate(one, apiStyle).notices).toBeUndefined();
    });
  }

  it("keeps two pairs of types apart whose names join alike", () => {
    const { files, notices } = generate(
      document(
        type("Post", [relation("vaults", "TagVault")]),
        type("PostTag", [relation("vaults", "Vault")]),
        type("TagVault", []),
        type("Vault", []),
      ),
      "laravel",
    );
    expect(content(files, "app/Models/Post.php")).toContain("'post_tag_vault', 'post_id'");
    expect(content(files, "app/Models/PostTag.php")).toContain(
      "'post_tag_vault_vaults_lnk', 'post_tag_id', 'vault_id'",
    );
    expect(notices).toBeUndefined();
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
    it(`refuses one to the built-in user, whose table is the app's own (${apiStyle})`, () => {
      const gaps = keyGaps(document(user, type("Note", [list("owners", "User", "foo")])), apiStyle);
      expect(gaps).toEqual([
        {
          feature: "relationKey",
          location: { contentType: "Note", field: "owners" },
          severity: "error",
          message: expect.stringContaining('"foo_id"'),
        },
      ]);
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
