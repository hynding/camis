import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { strapiAdapter } from "./generate";
import { importDocument } from "./import/import-document";

const doc: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "Article",
      kind: "collection",
      fields: [
        { type: "string", name: "title" },
        {
          type: "relation",
          name: "author",
          relationKind: "manyToOne",
          target: "Author",
          inverse: "articles",
        },
      ],
      options: { draftPublish: true },
    },
    { name: "Author", kind: "collection", fields: [{ type: "string", name: "name" }] },
  ],
  components: [],
};

describe("strapiAdapter.generate", () => {
  it("emits a schema.json + api files for every content type, plus the skeleton", () => {
    const result = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "blog" });
    const paths = result.files.map((f) => f.path);
    expect(paths).toContain("src/api/article/content-types/article/schema.json");
    expect(paths).toContain("src/api/author/content-types/author/schema.json");
    expect(paths).toContain("package.json");
    expect(result.manifest.files.length).toBeGreaterThan(0);
  });

  it("installs the color-picker plugin for a color field, in a content type or a component", () => {
    const pkg = (d: IrDocument) =>
      JSON.parse(
        strapiAdapter
          .generate({ document: d, roles: [] }, { projectName: "blog" })
          .files.find((f) => f.path === "package.json")!.content,
      ).dependencies as Record<string, string>;
    expect(pkg(doc)["@strapi/plugin-color-picker"]).toBeUndefined();
    expect(
      pkg({
        ...doc,
        components: [{ name: "Theme", fields: [{ type: "color", name: "background" }] }],
      })["@strapi/plugin-color-picker"],
    ).toBeDefined();
  });

  it("derives names even if the input is not pre-normalized (generate normalizes)", () => {
    const result = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "blog" });
    const schemaFile = result.files.find((f) => f.path.endsWith("article/schema.json"))!;
    expect(JSON.parse(schemaFile.content).info.pluralName).toBe("articles");
  });

  it("reports softDelete as a capability gap", () => {
    const withSoftDelete: IrDocument = {
      ...doc,
      contentTypes: [
        { ...doc.contentTypes[0]!, options: { softDelete: true } },
        doc.contentTypes[1]!,
      ],
    };
    const result = strapiAdapter.generate(
      { document: withSoftDelete, roles: [] },
      { projectName: "blog" },
    );
    expect(result.gaps.gaps.some((g) => g.feature === "softDelete")).toBe(true);
  });
});

it("emits the AI provider + lifecycle for an AI-bearing content type", () => {
  const r = strapiAdapter.generate(
    {
      document: {
        version: 1,
        contentTypes: [
          {
            name: "Article",
            kind: "collection",
            fields: [
              { type: "text", name: "body" },
              {
                type: "text",
                name: "summary",
                ai: { prompt: "Sum {{body}}", trigger: "onCreate" },
              },
            ],
          },
        ],
        components: [],
      },
      roles: [],
    } as never,
    { projectName: "blog" },
  );
  const paths = r.files.map((f) => f.path);
  expect(paths).toContain("src/ai/provider.ts");
  expect(paths).toContain("src/api/article/content-types/article/lifecycles.ts");
});
it("emits no AI files when no content type has an ai field", () => {
  const r = strapiAdapter.generate(
    {
      document: {
        version: 1,
        contentTypes: [
          { name: "Article", kind: "collection", fields: [{ type: "text", name: "body" }] },
        ],
        components: [],
      },
      roles: [],
    } as never,
    { projectName: "blog" },
  );
  expect(r.files.some((f) => f.path === "src/ai/provider.ts")).toBe(false);
});
it("gaps a content type with BOTH a hook and an ai field (lifecycle collision)", () => {
  const r = strapiAdapter.generate(
    {
      document: {
        version: 1,
        hooks: [
          {
            name: "Enrich",
            trigger: "onPublish",
            contentType: "Article",
            input: [{ name: "body", type: "text" }],
            output: [{ name: "summary", type: "text" }],
          },
        ],
        contentTypes: [
          {
            name: "Article",
            kind: "collection",
            fields: [
              { type: "text", name: "body" },
              {
                type: "text",
                name: "summary",
                ai: { prompt: "Sum {{body}}", trigger: "onCreate" },
              },
            ],
          },
        ],
        components: [],
      },
      roles: [],
    } as never,
    { projectName: "blog" },
  );
  expect(
    r.gaps.gaps.some(
      (g) => g.feature === "aiHookCollision" && g.location.contentType === "Article",
    ),
  ).toBe(true);
  expect(
    r.files.filter((f) => f.path === "src/api/article/content-types/article/lifecycles.ts"),
  ).toHaveLength(1);
});

describe("strapiAdapter.generate — components + inverses", () => {
  const doc = {
    version: 1 as const,
    contentTypes: [
      {
        name: "Article",
        kind: "collection" as const,
        fields: [
          {
            type: "relation" as const,
            name: "author",
            relationKind: "manyToOne" as const,
            target: "Author",
            inverse: "articles",
          },
          { type: "component" as const, name: "seo", component: "SeoMeta", repeatable: false },
          { type: "dynamicZone" as const, name: "blocks", components: ["SeoMeta"] },
        ],
      },
      {
        name: "Author",
        kind: "collection" as const,
        fields: [{ type: "string" as const, name: "name" }],
      },
    ],
    components: [{ name: "SeoMeta", fields: [{ type: "string" as const, name: "metaTitle" }] }],
  };

  it("emits a component json file", () => {
    const r = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "blog" });
    expect(r.files.map((f) => f.path)).toContain("src/components/shared/seo-meta.json");
  });

  it("honors component.names for the folder and collectionName", () => {
    const named = {
      ...doc,
      components: [
        {
          name: "Money",
          fields: [{ type: "bigInteger" as const, name: "minor" }],
          names: { collection: "components_finance_money", group: "finance" },
        },
      ],
    };
    const r = strapiAdapter.generate({ document: named, roles: [] }, { projectName: "blog" });
    const money = r.files.find((f) => f.path === "src/components/finance/money.json");
    expect(money).toBeDefined();
    expect(JSON.parse(money!.content).collectionName).toBe("components_finance_money");
  });

  // A component reference names the file's folder, not a fixed "shared": the two must agree or
  // Strapi cannot resolve the uid.
  it("references a grouped component by its own category in every schema that uses it", () => {
    const named = {
      ...doc,
      contentTypes: [
        {
          name: "Transaction",
          kind: "collection" as const,
          fields: [
            { type: "component" as const, name: "amount", component: "Money", repeatable: false },
          ],
        },
      ],
      components: [
        {
          name: "Money",
          fields: [
            { type: "bigInteger" as const, name: "minor" },
            { type: "component" as const, name: "seo", component: "SeoMeta", repeatable: false },
          ],
          names: { collection: "components_finance_money", group: "finance" },
        },
        { name: "SeoMeta", fields: [{ type: "string" as const, name: "metaTitle" }] },
      ],
    };
    const r = strapiAdapter.generate({ document: named, roles: [] }, { projectName: "blog" });
    const transaction = JSON.parse(
      r.files.find((f) => f.path.endsWith("transaction/schema.json"))!.content,
    );
    expect(transaction.attributes.amount.component).toBe("finance.money");
    const money = JSON.parse(
      r.files.find((f) => f.path === "src/components/finance/money.json")!.content,
    );
    expect(money.attributes.seo.component).toBe("shared.seo-meta");
  });

  it("falls back to the shared folder and default collectionName without names", () => {
    const r = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "blog" });
    const seo = r.files.find((f) => f.path === "src/components/shared/seo-meta.json");
    expect(seo).toBeDefined();
    expect(JSON.parse(seo!.content).collectionName).toBe("components_shared_seo_metas");
  });

  // Strapi owns the users-permissions user content type, so the inverse of a relation that
  // targets it cannot be declared in a schema.json this generator writes. Without the plugin
  // extension Strapi refuses to boot: "inversedBy attribute … not found target".
  it("routes an inverse on the builtin user into the users-permissions plugin extension", () => {
    const withUser = {
      version: 1 as const,
      contentTypes: [
        {
          name: "Task",
          kind: "collection" as const,
          fields: [
            {
              type: "relation" as const,
              name: "assignee",
              relationKind: "manyToOne" as const,
              target: "User",
              inverse: "tasks",
            },
          ],
        },
        {
          name: "User",
          kind: "collection" as const,
          builtin: "user" as const,
          fields: [{ type: "string" as const, name: "username" }],
        },
      ],
      components: [],
    };
    const r = strapiAdapter.generate({ document: withUser, roles: [] }, { projectName: "blog" });
    const ext = r.files.find((f) => f.path === "src/extensions/users-permissions/strapi-server.ts");
    expect(ext).toBeDefined();
    expect(ext!.content).toContain('"mappedBy": "assignee"');
    expect(ext!.content).toContain('"target": "api::task.task"');
    // The owning side still declares inversedBy; the extension is what makes it resolvable.
    const task = JSON.parse(r.files.find((f) => f.path.endsWith("task/schema.json"))!.content);
    expect(task.attributes.assignee.inversedBy).toBe("tasks");
  });

  it("adds no attribute to the builtin user when nothing inverts onto it", () => {
    const r = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "blog" });
    const ext = r.files.find((f) => f.path === "src/extensions/users-permissions/strapi-server.ts");
    expect(ext!.content).not.toContain("schema.attributes,");
  });

  it("adds the synthesized inverse attribute to the target type schema", () => {
    const r = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "blog" });
    const author = JSON.parse(r.files.find((f) => f.path.endsWith("author/schema.json"))!.content);
    expect(author.attributes.articles).toEqual({
      type: "relation",
      relation: "oneToMany",
      target: "api::article.article",
      mappedBy: "author",
    });
  });

  it("writes a dynamic zone, which Strapi keeps natively", () => {
    const r = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "blog" });
    expect(r.gaps.gaps.some((g) => g.feature === "dynamicZone")).toBe(false);
    const article = JSON.parse(
      r.files.find((f) => f.path.endsWith("article/schema.json"))!.content,
    );
    expect(article.attributes.blocks).toEqual({
      type: "dynamiczone",
      components: ["shared.seo-meta"],
    });
  });
});

describe("builtin user round-trip", () => {
  const doc = {
    version: 1 as const,
    contentTypes: [
      {
        name: "Note",
        kind: "collection" as const,
        fields: [
          { type: "text" as const, name: "text" },
          {
            type: "relation" as const,
            name: "owner",
            relationKind: "manyToOne" as const,
            target: "User",
          },
        ],
      },
      {
        name: "User",
        kind: "collection" as const,
        builtin: "user" as const,
        fields: [
          { type: "string" as const, name: "username", required: true, unique: true },
          { type: "email" as const, name: "email", required: true },
        ],
      },
    ],
    components: [],
  };

  it("emits no schema files for the builtin user and targets the plugin UID", () => {
    const result = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "t" });
    const paths = result.files.map((f) => f.path);
    expect(paths.some((p) => p.startsWith("src/api/user/"))).toBe(false);
    const note = result.files.find(
      (f) => f.path === "src/api/note/content-types/note/schema.json",
    )!;
    const parsed = JSON.parse(note.content) as {
      attributes: Record<string, { target?: string }>;
    };
    expect(parsed.attributes.owner?.target).toBe("plugin::users-permissions.user");
  });

  it("round-trips through import back to the same builtin User document", () => {
    const files = strapiAdapter.generate({ document: doc, roles: [] }, { projectName: "t" }).files;
    const { document } = importDocument(files);
    expect(document.ok).toBe(true);
    if (!document.ok) return;
    const user = document.value.contentTypes.find((ct) => ct.name === "User");
    expect(user?.builtin).toBe("user");
    const note = document.value.contentTypes.find((ct) => ct.name === "Note")!;
    expect(note.fields.find((f) => f.name === "owner")).toEqual({
      type: "relation",
      name: "owner",
      relationKind: "manyToOne",
      target: "User",
    });
  });
});
