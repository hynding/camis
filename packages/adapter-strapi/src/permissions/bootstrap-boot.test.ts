import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "../generate";
import { publicReadBundle, someConditionsBundle } from "../__fixtures__/note-grants";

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
}

/** Runs the bootstrap once against `stored`, which keeps what it creates for a later boot. */
const runBootstrap = async (
  bundle: IrBundle,
  stored: Stored = { roles: new Map(), permissions: [] },
): Promise<Record<string, unknown>[]> => {
  const index = fileContent(bundle, "src/index.ts");
  const js = ts
    .transpileModule(index, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/^import .*$/gm, "")
    .replace("export default", "return");
  const module = new Function("conditions", "roles", "apiRoles", js) as (...args: unknown[]) => {
    bootstrap: (p: { strapi: unknown }) => Promise<void>;
  };
  const created: Record<string, unknown>[] = [];
  const store = (stored.store ??= new Map());
  const query = (uid: string) => ({
    findOne: async ({ where }: { where: Record<string, unknown> }) => {
      if (uid === "admin::permission")
        return stored.permissions.find((row) => matches(row, where)) ?? null;
      const id = uid === "admin::role" ? stored.roles.get(where.name as string) : undefined;
      return id === undefined ? null : { id };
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
      const row = { ...data, id: stored.permissions.length + 1000 };
      created.push(data);
      stored.permissions.push(row);
      return row;
    },
  });
  const strapi = {
    query,
    store: ({ name }: { name: string }) => ({
      get: async ({ key }: { key: string }) => store.get(`${name}:${key}`) ?? null,
      set: async ({ key, value }: { key: string; value: unknown }) => {
        store.set(`${name}:${key}`, value);
      },
    }),
    admin: { services: { permission: { conditionProvider: { registerMany: async () => {} } } } },
  };
  const conditions = bundle.roles.some((r) => r.grants.some((g) => g.condition !== undefined))
    ? []
    : undefined;
  const roles: unknown = JSON.parse(fileContent(bundle, "src/permissions/roles.json"));
  const apiRoles: unknown = JSON.parse(fileContent(bundle, "src/permissions/api-roles.json"));
  await module(conditions, roles, apiRoles).bootstrap({ strapi });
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
});
