import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";
import { blog } from "./__fixtures__/blog";
import { onDeleteBundle } from "./__fixtures__/on-delete";
import { ACCOUNT_SESSIONS_PATH } from "./accounts";
import { USERS_PERMISSIONS_EXTENSION_PATH } from "./extensions";

// #159: every project ends an account's sessions with a change of its credentials, whatever else
// it generates. The runtime's own tests are src/runtime/accounts.test.ts.
const plain = strapiAdapter.generate({ document: blog, roles: [] }, { projectName: "blog" });
const content = (path: string, files = plain.files): string => {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`not generated: ${path}`);
  return file.content;
};

describe("an account's sessions, on Strapi", () => {
  it("copies the runtime into a project that asks for nothing", () => {
    expect(ACCOUNT_SESSIONS_PATH).toBe("src/accounts/sessions.ts");
    expect(content(ACCOUNT_SESSIONS_PATH)).toContain("@camis:generated");
    expect(content(ACCOUNT_SESSIONS_PATH)).toContain("export const endSessions");
  });

  it("wraps users-permissions in its extension, with what else the project adds", async () => {
    await expect(content(USERS_PERMISSIONS_EXTENSION_PATH)).toMatchFileSnapshot(
      "./__golden__/users-permissions.strapi-server.ts.txt",
    );
    const guarded = content(
      USERS_PERMISSIONS_EXTENSION_PATH,
      strapiAdapter.generate(onDeleteBundle, { projectName: "properties" }).files,
    );
    expect(guarded.indexOf("guardAccounts(strapi)")).toBeGreaterThan(-1);
  });

  // The document service runs its middlewares in the order they are registered. The accounts' opens
  // the transaction of a user's delete, and guardDeletes starts a delete that met a deadlock again
  // only while the transaction is its own.
  it.each([
    ["the extension", USERS_PERMISSIONS_EXTENSION_PATH, []],
    ["the safeguards", "src/api/camis-safeguards/index.ts", [USERS_PERMISSIONS_EXTENSION_PATH]],
  ])("applies onDelete outside the accounts' transaction in %s", (_, path, protectedPaths) => {
    const { files } = strapiAdapter.generate(onDeleteBundle, {
      projectName: "properties",
      protectedPaths,
    });
    const module = content(path, files);
    expect(module.indexOf("guardDeletes(strapi")).toBeGreaterThan(-1);
    expect(module.indexOf("guardDeletes(strapi")).toBeLessThan(
      module.indexOf("guardAccounts(strapi"),
    );
  });

  it("keeps a failed query's values out of its error, before anything else is registered", () => {
    expect(content("src/database/failed-queries.ts")).toContain("export const hideQueryValues");
    const extension = content(USERS_PERMISSIONS_EXTENSION_PATH);
    expect(extension).toContain("  hideQueryValues(strapi);\n");
    expect(content("DEPLOY.md")).toContain("## Failed queries in the log");
  });

  // In every project, whatever its roles: a custom API token is held to its scopes too.
  it("holds a populate's filters and sorts to what the caller may find", () => {
    expect(content("src/content-api/populate-filters.ts")).toContain(
      "export const guardPopulateFilters",
    );
    expect(content(USERS_PERMISSIONS_EXTENSION_PATH)).toContain(
      "  guardPopulateFilters(strapi);\n",
    );
    expect(content("DEPLOY.md")).toContain("## Filters inside a populate");
  });

  it("tells the operator what an API token needs and what a custom one is refused", () => {
    const deploy = content("DEPLOY.md");
    expect(deploy).toContain("## API tokens");
    expect(deploy).toContain("ENCRYPTION_KEY");
    expect(deploy).toContain("apiCustomToken");
  });

  it("depends on @strapi/utils, whose errors the runtime throws", () => {
    const pkg = JSON.parse(content("package.json")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["@strapi/utils"]).toBe(pkg.dependencies["@strapi/strapi"]);
  });

  it("tells the operator what ends a session, and what does not", () => {
    const deploy = content("DEPLOY.md");
    expect(deploy).toContain("## Accounts and their sessions");
    expect(deploy).toContain("endSessions(strapi, user.id)");
    expect(deploy).toContain("CAMIS_JWT_MANAGEMENT");
    // What Strapi 5.67 does of its own since the release projects had before.
    expect(deploy).toContain("GET /api/auth/sessions");
    expect(deploy).toContain('`{"scope": "all"}`');
    expect(deploy).toMatch(/hook on the built-in User\s+awaits/);
  });

  it("sends the writes of an account to the webhooks that name accounts, and says how to", () => {
    expect(content("src/accounts/webhooks.ts")).toContain("@camis:generated");
    expect(content(USERS_PERMISSIONS_EXTENSION_PATH)).toContain(
      "  limitAccountWebhooks(strapi);\n",
    );
    const deploy = content("DEPLOY.md").replace(/\s+/g, " ");
    expect(deploy).toContain("## Accounts and webhooks");
    expect(deploy).toContain("`contentTypeEvents`");
    expect(deploy).toContain('"plugin::users-permissions.user"');
  });

  it("limits what is asked of one account, where the settings say so", () => {
    expect(content("src/accounts/limits.ts")).toContain("@camis:generated");
    const extension = content("src/extensions/users-permissions/strapi-server.ts");
    expect(extension).toContain("limitAccounts(strapi);");
    const deploy = content("DEPLOY.md");
    for (const name of ["SIGN_IN_PER_ACCOUNT", "PASSWORD_PER_ACCOUNT", "ACCOUNT_MAIL"])
      expect(deploy).toContain(`CAMIS_${name}_PER_HOUR`);
  });
});
