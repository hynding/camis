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

/** The admin roles and permissions a database keeps between boots. */
interface Stored {
  roles: Map<string, number>;
  permissions: Record<string, unknown>[];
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
  let rows = 0;
  const query = (uid: string) => ({
    findOne: async ({ where }: { where: Record<string, unknown> }) => {
      if (uid === "admin::permission")
        return stored.permissions.find((row) => matches(row, where)) ?? null;
      const id = uid === "admin::role" ? stored.roles.get(where.name as string) : undefined;
      return id === undefined ? null : { id };
    },
    findMany: async () => [],
    delete: async () => undefined,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      // Each role created is a row of its own, which its permissions name.
      if (uid === "admin::role") stored.roles.set(data.name as string, ++rows);
      if (uid !== "admin::permission") return { id: rows };
      const row = await sqliteAdminPermissionCreate({ data });
      created.push(data);
      stored.permissions.push(data);
      return row;
    },
  });
  const strapi = {
    query,
    store: () => ({ get: async () => null, set: async () => undefined }),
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
