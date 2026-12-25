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

  it("wraps users-permissions in its extension, ahead of what else the project adds", async () => {
    await expect(content(USERS_PERMISSIONS_EXTENSION_PATH)).toMatchFileSnapshot(
      "./__golden__/users-permissions.strapi-server.ts.txt",
    );
    const guarded = content(
      USERS_PERMISSIONS_EXTENSION_PATH,
      strapiAdapter.generate(onDeleteBundle, { projectName: "properties" }).files,
    );
    expect(guarded.indexOf("guardAccounts(strapi)")).toBeGreaterThan(-1);
    expect(guarded.indexOf("guardAccounts(strapi)")).toBeLessThan(guarded.indexOf("guardDeletes("));
  });

  it("keeps a failed query's values out of its error, before anything else is registered", () => {
    expect(content("src/database/failed-queries.ts")).toContain("export const hideQueryValues");
    const extension = content(USERS_PERMISSIONS_EXTENSION_PATH);
    expect(extension).toContain("  hideQueryValues(strapi);\n");
    expect(content("DEPLOY.md")).toContain("## Failed queries in the log");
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
