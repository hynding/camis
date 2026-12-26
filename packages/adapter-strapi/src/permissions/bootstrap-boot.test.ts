import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "../generate";
import { publicReadBundle, someConditionsBundle } from "../__fixtures__/note-grants";
import { fakeAdmin, type FakeContent } from "./runtime/__fixtures__/admin-permissions";
import { adminPermissionForms } from "./runtime/admin-properties";

const generatedFiles = (bundle: IrBundle) =>
  strapiAdapter.generate(bundle, { projectName: "notes" }).files;

const fileContent = (bundle: IrBundle, path: string): string =>
  generatedFiles(bundle).find((f) => f.path === path)!.content;

const relativeImports = (source: string): string[] =>
  [...source.matchAll(/^import .* from "(\.\/[^"]+)";$/gm)].map((m) => m[1]!);

/** The path Strapi's TypeScript build resolves a relative import of `src/index.ts` to. */
const resolvedPath = (specifier: string): string => {
  const path = `src/${specifier.slice(2)}`;
  return path.endsWith(".json") ? path : `${path}.ts`;
};

/**
 * Strapi 5's query engine binds an admin permission's absent `conditions` (a json column) as
 * `undefined`, which sqlite refuses: the first boot of the project crashes.
 */
const sqliteAdminPermissionCreate = async ({ data }: { data: Record<string, unknown> }) => {
  if (!Array.isArray(data.conditions)) {
    throw new TypeError(
      "insert into `admin_permissions` - SQLite3 can only bind numbers, strings, bigints, buffers, and null",
    );
  }
  return { id: 1 };
};

/** Whether `row` holds every value `where` names (Strapi's query engine's equality). */
const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([key, value]) => row[key] === value);

/** The admin roles and permissions a database keeps between boots, and Strapi's core store. */
interface Stored {
  roles: Map<string, number>;
  permissions: Record<string, unknown>[];
  store?: Map<string, unknown>;
  /** A role's code, which Strapi gives its own roles and those an administrator makes. */
  codes?: Map<string, string>;
  /** The types and locales there are, for a test of what depends on them. */
  content?: FakeContent;
  /** What the bootstrap logged as a warning. */
  warnings?: string[];
}

/** Runs the bootstrap once against `stored`, which keeps what it creates for a later boot. */
const runBootstrap = async (
  bundle: IrBundle,
  stored: Stored = { roles: new Map(), permissions: [] },
  env: Record<string, string> = {},
): Promise<Record<string, unknown>[]> => {
  const index = fileContent(bundle, "src/index.ts");
  const js = ts
    .transpileModule(index, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/^import .*$/gm, "")
    .replace("export default", "return");
  const module = new Function("conditions", "roles", "apiRoles", "adminPermissionForms", js) as (
    ...args: unknown[]
  ) => {
    bootstrap: (p: { strapi: unknown }) => Promise<void>;
  };
  const created: Record<string, unknown>[] = [];
  const store = (stored.store ??= new Map());
  const query = (uid: string) => ({
    findOne: async ({ where }: { where: Record<string, unknown> }) => {
      if (uid === "admin::permission")
        return stored.permissions.find((row) => matches(row, where)) ?? null;
      const id = uid === "admin::role" ? stored.roles.get(where.name as string) : undefined;
      return id === undefined
        ? null
        : { id, code: stored.codes?.get(where.name as string) ?? null };
    },
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      uid === "admin::permission" ? stored.permissions.filter((row) => matches(row, where)) : [],
    delete: async ({ where }: { where: Record<string, unknown> }) => {
      if (uid === "admin::permission")
        stored.permissions = stored.permissions.filter((row) => !matches(row, where));
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      // Each role created is a row of its own, which its permissions name.
      if (uid === "admin::role") {
        const id = stored.roles.size + 1;
        stored.roles.set(data.name as string, id);
        return { id };
      }
      if (uid !== "admin::permission") return { id: 0 };
      await sqliteAdminPermissionCreate({ data });
      // A fresh id however many rows were deleted, as a database's sequence gives.
      const row = {
        ...data,
        id: Math.max(999, ...stored.permissions.map((p) => p.id as number)) + 1,
      };
      created.push(data);
      stored.permissions.push(row);
      return row;
    },
  });
  const { admin, ...content } = fakeAdmin(stored.content ?? { types: {} });
  const permission = {
    ...admin.services.permission,
    conditionProvider: { registerMany: async () => {} },
  };
  const strapi = {
    ...content,
    query,
    log: { warn: (message: string) => (stored.warnings ??= []).push(message) },
    store: ({ name }: { name: string }) => ({
      get: async ({ key }: { key: string }) => store.get(`${name}:${key}`) ?? null,
      set: async ({ key, value }: { key: string; value: unknown }) => {
        store.set(`${name}:${key}`, value);
      },
    }),
    admin: { services: { ...admin.services, permission } },
  };
  const conditions = bundle.roles.some((r) => r.grants.some((g) => g.condition !== undefined))
    ? []
    : undefined;
  const roles: unknown = JSON.parse(fileContent(bundle, "src/permissions/roles.json"));
  const apiRoles: unknown = JSON.parse(fileContent(bundle, "src/permissions/api-roles.json"));
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    await module(conditions, roles, apiRoles, adminPermissionForms).bootstrap({ strapi });
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
  return created;
};

describe("generated bootstrap boots", () => {
  describe.each([
    ["no grant carries a condition", publicReadBundle],
    ["only some grants carry a condition", someConditionsBundle],
  ])("when %s", (_, bundle) => {
    it("imports only modules the project emits", () => {
      const paths = new Set(generatedFiles(bundle).map((f) => f.path));
      for (const specifier of relativeImports(fileContent(bundle, "src/index.ts"))) {
        expect(paths, specifier).toContain(resolvedPath(specifier));
      }
    });

    it("seeds every admin permission, with conditions an empty list when it has none", async () => {
      const created = await runBootstrap(bundle);
      expect(created.length).toBeGreaterThan(0);
      for (const data of created) expect(Array.isArray(data.conditions)).toBe(true);
    });
  });

  // Strapi keeps the admin permissions in its database between boots: a second boot finds each
  // one it seeded and adds none again (#100).
  it("seeds each admin permission once, however often the project boots", async () => {
    const stored: Stored = { roles: new Map(), permissions: [] };
    const first = await runBootstrap(someConditionsBundle, stored);
    expect(first.length).toBeGreaterThan(0);
    expect(await runBootstrap(someConditionsBundle, stored)).toEqual([]);
    expect(stored.permissions).toHaveLength(first.length);
  });

  // Two grants on one type under different conditions are two permissions of one action and
  // subject: each is seeded, and a second boot seeds neither again.
  const twoConditions = (left: number, right: number): IrBundle => ({
    document: someConditionsBundle.document,
    roles: [
      {
        name: "editor",
        grants: [left, right].map((value) => ({
          contentType: "Note",
          actions: ["read" as const],
          condition: {
            kind: "eq" as const,
            left: { kind: "var" as const, name: "user.id" },
            right: { kind: "lit" as const, value },
          },
        })),
      },
    ],
  });
  const readsOf = (stored: Stored) =>
    stored.permissions
      .filter((p) => p.action === "plugin::content-manager.explorer.read")
      .map((p) => (p.conditions as string[]).join());
  it("seeds every permission sharing an action and subject, each once", async () => {
    const stored: Stored = { roles: new Map(), permissions: [] };
    await runBootstrap(twoConditions(1, 2), stored);
    expect(readsOf(stored)).toHaveLength(2);
    expect(new Set(readsOf(stored)).size).toBe(2);
    expect(await runBootstrap(twoConditions(1, 2), stored)).toEqual([]);
  });
  // A condition changed in the IR replaces the permission an earlier boot seeded, and a row an
  // administrator added to the role is left as it is.
  it("revokes a permission an earlier boot seeded that the role no longer holds, and only that", async () => {
    const stored: Stored = { roles: new Map(), permissions: [] };
    await runBootstrap(twoConditions(1, 2), stored);
    const [before] = readsOf(stored);
    const role = stored.roles.get("editor");
    stored.permissions.push({
      id: 1,
      action: "plugin::content-manager.explorer.read",
      subject: "api::note.note",
      role,
      conditions: ["admin::is-creator"],
    });
    await runBootstrap(twoConditions(1, 3), stored);
    const after = readsOf(stored);
    expect(after).toHaveLength(3);
    expect(after).toContain(before);
    expect(after).toContain("admin::is-creator");
    expect(await runBootstrap(twoConditions(1, 3), stored)).toEqual([]);
  });

  it("keeps a grant's condition on its admin permission", async () => {
    const created = await runBootstrap(someConditionsBundle);
    const conditioned = created.filter((d) => (d.conditions as string[]).length > 0);
    expect(conditioned).toHaveLength(1);
  });

  it("a bootstrap without conditions matches the golden", async () => {
    await expect(fileContent(publicReadBundle, "src/index.ts")).toMatchFileSnapshot(
      "../__golden__/permissions.public-read.index.ts.txt",
    );
  });

  // A project upgraded from a camis that recorded nothing: the role's rows are its earlier
  // seeds, or an administrator's, and the bootstrap cannot tell which. It deletes none, and
  // warns of each that no wanted permission matches, for the operator to review.
  const upgraded = (codes?: Map<string, string>): Stored => {
    const stored: Stored = { roles: new Map([["editor", 7]]), permissions: [], store: new Map() };
    if (codes !== undefined) stored.codes = codes;
    stored.permissions.push({
      id: 1,
      role: 7,
      action: "plugin::content-manager.explorer.read",
      subject: "api::note.note",
      properties: {},
      conditions: [],
    });
    return stored;
  };
  it("warns of a row an earlier camis may have seeded that no wanted permission matches, and keeps it", async () => {
    const stored = upgraded();
    await runBootstrap(twoConditions(1, 2), stored);
    expect(readsOf(stored)).toHaveLength(3);
    expect(readsOf(stored)).toContain("");
    expect(stored.warnings).toHaveLength(1);
    const [warning] = stored.warnings!;
    expect(warning).toContain('admin role "editor"');
    expect(warning).toContain('["plugin::content-manager.explorer.read","api::note.note",{},[]]');
    expect(warning).toContain("CAMIS_ADOPT_ADMIN_PERMISSIONS=true");
    // A row it seeded itself is recorded, and no reason to warn on the next boot.
    stored.warnings = [];
    await runBootstrap(twoConditions(1, 2), stored);
    expect(stored.warnings).toHaveLength(1);
  });

  it("adopts a role's rows when CAMIS_ADOPT_ADMIN_PERMISSIONS is true, revoking those the IR no longer grants", async () => {
    const stored = upgraded();
    await runBootstrap(twoConditions(1, 2), stored, { CAMIS_ADOPT_ADMIN_PERMISSIONS: "true" });
    expect(readsOf(stored)).toHaveLength(2);
    expect(readsOf(stored)).not.toContain("");
    expect(stored.warnings ?? []).toEqual([]);
    // Adopted, every row is recorded: a later boot without the variable reconciles them alone.
    await runBootstrap(twoConditions(1, 3), stored);
    expect(readsOf(stored)).toHaveLength(2);
    expect(stored.warnings ?? []).toEqual([]);
  });

  // An IR role named as one of Strapi's own (Editor, Author) maps onto it, whose default rows no
  // boot recorded: camis cannot tell them from an earlier camis's seeds, and never adopts them, so
  // it names them for the operator once, and again only when they change, not on every boot.
  it("names the unclaimed rows of a role carrying a code once, and again only when they change", async () => {
    const stored = upgraded(new Map([["editor", "strapi-editor"]]));
    await runBootstrap(twoConditions(1, 2), stored);
    expect(stored.warnings).toHaveLength(1);
    const [warning] = stored.warnings!;
    expect(warning).toContain('admin role "editor"');
    expect(warning).toContain("carries a code");
    expect(warning).toContain('["plugin::content-manager.explorer.read","api::note.note",{},[]]');
    expect(warning).not.toContain("CAMIS_ADOPT_ADMIN_PERMISSIONS");
    stored.warnings = [];
    await runBootstrap(twoConditions(1, 2), stored);
    expect(stored.warnings).toEqual([]);
    stored.permissions.push({
      id: 2,
      role: 7,
      action: "plugin::content-manager.explorer.delete",
      subject: "api::note.note",
      properties: {},
      conditions: [],
    });
    await runBootstrap(twoConditions(1, 2), stored);
    expect(stored.warnings).toHaveLength(1);
    expect(stored.warnings![0]).toContain("explorer.delete");
  });

  it("adopts no row of a role Strapi or an administrator made, which carries a code", async () => {
    const stored = upgraded(new Map([["editor", "strapi-editor"]]));
    await runBootstrap(twoConditions(1, 2), stored, { CAMIS_ADOPT_ADMIN_PERMISSIONS: "true" });
    expect(readsOf(stored)).toHaveLength(3);
    expect(stored.warnings).toHaveLength(1);
  });

  // Strapi deletes at boot a permission on a type that keeps locales naming neither its fields nor
  // its locales, and gives nothing in a locale it does not name (#165).
  describe("on a type that keeps locales", () => {
    const bundleOf = (grants: IrBundle["roles"][number]["grants"]): IrBundle => ({
      document: someConditionsBundle.document,
      roles: [{ name: "editor", grants }],
    });
    const editors = bundleOf([
      {
        contentType: "Note",
        actions: ["read", "delete"],
        fieldRules: [{ field: "title", access: "write" }],
      },
    ]);
    const NOTE = "api::note.note";
    const contentOf = (locales: string[], localized = true, ...fields: string[]): FakeContent => ({
      types: {
        [NOTE]: {
          attributes: Object.fromEntries(
            ["title", ...fields].map((name) => [name, { type: "string" }]),
          ),
          localized,
        },
      },
      locales,
    });
    const database = (content: FakeContent): Stored => ({
      roles: new Map(),
      permissions: [],
      content,
    });
    const held = ({ permissions }: Stored) =>
      permissions
        .map(({ action, properties }) => [String(action).split(".").at(-1), properties ?? {}])
        .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
    const SEEDS = "camis:seeded-admin-permissions";
    const every = (fields: string[], locales: string[]) => [
      ["create", { fields: ["title"], locales }],
      ["delete", { locales }],
      ["read", { fields, locales }],
      ["update", { fields: ["title"], locales }],
    ];
    /** The rows of an earlier camis, which named no locale, and its record of them. */
    const before = (content: FakeContent): Stored => {
      const stored: Stored = { ...database(content), roles: new Map([["editor", 1]]) };
      const rows = [
        ["create", { fields: ["title"] }],
        ["delete", {}],
        ["read", {}],
        ["update", { fields: ["title"] }],
      ] as const;
      const keys = rows.map(([name, properties], id) => {
        const action = `plugin::content-manager.explorer.${name}`;
        stored.permissions.push({
          id,
          role: 1,
          action,
          subject: NOTE,
          properties,
          conditions: [],
        });
        return JSON.stringify([action, NOTE, properties, []]);
      });
      stored.store = new Map([[SEEDS, { editor: keys }]]);
      return stored;
    };

    it("seeds each permission with its fields and locales, once", async () => {
      const stored = database(contentOf(["en", "fr"], true, "text"));
      await runBootstrap(editors, stored);
      expect(held(stored)).toEqual(every(["title", "text"], ["en", "fr"]));
      expect(await runBootstrap(editors, stored)).toEqual([]);
      expect(stored.warnings).toBeUndefined();
    });

    it("replaces those an earlier camis seeded without them", async () => {
      const stored = before(contentOf(["en", "fr"], true, "text"));
      await runBootstrap(editors, stored);
      expect(held(stored)).toEqual(every(["title", "text"], ["en", "fr"]));
      expect(await runBootstrap(editors, stored)).toEqual([]);
      expect(stored.warnings).toBeUndefined();
    });

    it("replaces those of a type that began to keep locales, which Strapi gave the default one", async () => {
      const stored = before(contentOf(["en", "fr"]));
      for (const row of stored.permissions)
        row.properties = { ...(row.properties as object), locales: ["en"] };
      await runBootstrap(editors, stored);
      expect(held(stored)).toEqual(every(["title"], ["en", "fr"]));
      expect(stored.warnings).toBeUndefined();
    });

    it("follows a locale and a field added, and a field Strapi took out of a row", async () => {
      const stored = database(contentOf(["en"], true, "text"));
      await runBootstrap(editors, stored);
      stored.content = contentOf(["en", "fr"], true, "text", "note");
      await runBootstrap(editors, stored);
      expect(held(stored)).toEqual(every(["title", "text", "note"], ["en", "fr"]));
      stored.content = contentOf(["en", "fr"]);
      for (const row of stored.permissions) {
        const properties = row.properties as { fields?: string[] };
        if (properties.fields !== undefined) row.properties = { ...properties, fields: ["title"] };
      }
      await runBootstrap(editors, stored);
      expect(held(stored)).toEqual(every(["title"], ["en", "fr"]));
      // Its row all the same: taken from the IR, the grant is taken from the role.
      await runBootstrap(bundleOf([{ contentType: "Note", actions: ["delete"] }]), stored);
      expect(held(stored)).toEqual([["delete", { locales: ["en", "fr"] }]]);
      expect(stored.warnings).toBeUndefined();
    });

    // Strapi rewrote a component's path in the row, so each boot of an earlier camis added another.
    it("keeps one of the equal rows an earlier camis added at each boot", async () => {
      const stored = before(contentOf(["en"], false));
      stored.permissions.push({ ...stored.permissions[3]!, id: 7 });
      await runBootstrap(editors, stored);
      expect(held(stored)).toEqual([
        ["create", { fields: ["title"] }],
        ["delete", {}],
        ["read", {}],
        ["update", { fields: ["title"] }],
      ]);
    });

    // As one made by hand while an earlier camis's rows gave nothing. It is not camis's, so it is
    // named once the IR grants it no more.
    it("does not question an administrator's row that the IR grants too", async () => {
      const stored = database(contentOf(["en", "fr"]));
      await runBootstrap(editors, stored);
      stored.store = new Map();
      await runBootstrap(editors, stored);
      expect(stored.warnings).toBeUndefined();
      stored.codes = new Map([["editor", "editor-made-by-hand"]]);
      await runBootstrap(editors, stored);
      expect(stored.warnings).toBeUndefined();
      await runBootstrap(bundleOf([{ contentType: "Note", actions: ["delete"] }]), stored);
      expect(held(stored)).toHaveLength(4);
      expect(stored.warnings).toHaveLength(1);
      expect(stored.warnings![0]).not.toContain("explorer.delete");
    });

    it("leaves an administrator's own row, in one locale", async () => {
      const stored = database(contentOf(["en", "fr"]));
      await runBootstrap(editors, stored);
      const own = {
        id: 1,
        role: 1,
        action: "plugin::content-manager.explorer.publish",
        subject: NOTE,
        properties: { locales: ["en"] },
        conditions: [],
      };
      stored.permissions.push(own);
      await runBootstrap(editors, stored);
      expect(stored.permissions).toContainEqual(own);
    });
  });
});
