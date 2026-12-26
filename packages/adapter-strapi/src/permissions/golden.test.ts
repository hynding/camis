import { describe, expect, it } from "vitest";
import { strapiAdapter } from "../generate";
import { permissionsBundle } from "../__fixtures__/permissions";

// The gaps every project reports, named one by one so a gap of another feature is not hidden.
const PROJECT_WIDE_FEATURES = [
  "accountDeletion",
  "accountDeletionAdminDelete",
  "accountDeletionRole",
  "accountExistence",
  "securityHeaders",
  "contentApiThrottle",
];

describe("permissions golden", () => {
  const result = strapiAdapter.generate(permissionsBundle, { projectName: "blog" });

  it("roles.json matches the golden", async () => {
    const roles = result.files.find((f) => f.path === "src/permissions/roles.json")!.content;
    await expect(roles).toMatchFileSnapshot("../__golden__/permissions.roles.json");
  });
  it("conditions.ts matches the golden", async () => {
    const conditions = result.files.find(
      (f) => f.path === "src/permissions/conditions.ts",
    )!.content;
    await expect(conditions).toMatchFileSnapshot("../__golden__/permissions.conditions.ts.txt");
  });
  it("bootstrap index.ts matches the golden", async () => {
    const index = result.files.find((f) => f.path === "src/index.ts")!.content;
    await expect(index).toMatchFileSnapshot("../__golden__/permissions.index.ts.txt");
  });
  // Granting alone is one-way: a grant deleted from the IR stayed in a database an earlier
  // generation seeded, so the role kept an API permission camis no longer emits. The bootstrap
  // therefore revokes too — but only rows it owns: the `plugin::*` rows are Strapi's own defaults
  // (users-permissions' `user.me`, the auth endpoints), and deleting those breaks login itself,
  // except the ones the bootstrap itself created, which it keeps a record of in Strapi's store.
  it("bootstrap revokes stale api:: permissions and only the plugin:: ones it granted", () => {
    const index = result.files.find((f) => f.path === "src/index.ts")!.content;
    expect(index).toContain(
      'const owned = await strapi.query("plugin::users-permissions.permission").findMany({ where: { role: role.id } });',
    );
    expect(index).toContain('if (!p.action.startsWith("api::") && !mine.has(p.action)) continue;');
    expect(index).toContain("if (actions.includes(p.action)) continue;");
    expect(index).toContain(
      'await strapi.query("plugin::users-permissions.permission").delete({ where: { id: p.id } });',
    );
    // Revocation runs per managed role, inside grant(), so `public` and every api-roles.json role
    // is covered and no role absent from the IR is touched.
    expect(index.indexOf("const owned =")).toBeGreaterThan(index.indexOf("const grant ="));
    expect(index.indexOf("const owned =")).toBeLessThan(index.indexOf('await grant("public"'));
  });

  it("api-roles.json matches the golden", async () => {
    const apiRoles = result.files.find((f) => f.path === "src/permissions/api-roles.json")!.content;
    await expect(apiRoles).toMatchFileSnapshot("../__golden__/permissions.api-roles.json");
  });
  // The Editor's condition is enforced by the generated controller, so nothing is reported but
  // what an API token, which has no role to hold it to, is refused or not held to.
  it("gap report holds only the account routes' and the API tokens': the content API enforces the Editor's condition", () => {
    const own = result.gaps.gaps.filter((g) => !PROJECT_WIDE_FEATURES.includes(g.feature));
    expect(own.map((g) => [g.severity, g.feature, g.location.contentType])).toEqual([
      ["downgrade", "apiCustomToken", "Article"],
      ["downgrade", "apiCustomToken", "Article"],
      ["downgrade", "apiCustomToken", undefined],
    ]);
  });
  it("regeneration is idempotent", () => {
    const again = strapiAdapter.generate(permissionsBundle, { projectName: "blog" });
    expect(again).toEqual(result);
  });
});
