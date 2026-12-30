import { EMAIL_CHANGE_VECTORS_BUNDLE, withEmailChange } from "@camis/adapter-kernel";
import type { IrBundle } from "@camis/permissions";
import { describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";

// accounts.emailChange (#162): what the option adds to a project. The runtime's own tests are
// src/runtime/email-change.test.ts; scripts/email-change-smoke.ts runs it in a booted Strapi.
const generate = (bundle: IrBundle, protectedPaths: string[] = []) => {
  const result = strapiAdapter.generate(bundle, { projectName: "p", protectedPaths });
  return {
    ...result,
    paths: result.files.map((f) => f.path),
    at: (path: string): string => {
      const file = result.files.find((f) => f.path === path);
      if (file === undefined) throw new Error(`not generated: ${path}`);
      return file.content;
    },
  };
};
const plainDocument = { ...EMAIL_CHANGE_VECTORS_BUNDLE.document };
delete plainDocument.accounts;
const off = generate({ ...EMAIL_CHANGE_VECTORS_BUNDLE, document: plainDocument });
const on = generate(EMAIL_CHANGE_VECTORS_BUNDLE);
const EXTENSION = "src/extensions/users-permissions/strapi-server.ts";

describe("a project that does not ask for it", () => {
  it("has nothing of it, in any file", () => {
    expect(off.paths.filter((path) => path.includes("email-change"))).toEqual([]);
    for (const { path, content } of off.files) expect(content, path).not.toMatch(/email.?change/i);
  });

  it("exports nothing of its accounts' files that they did not", () => {
    for (const path of ["src/accounts/sessions.ts", "src/accounts/limits.ts"]) {
      expect(off.at(path)).not.toContain("change of address asks");
      expect(off.at(path)).not.toContain("export {");
      expect(off.at(path).endsWith("};\n")).toBe(true);
    }
  });
});

describe("a project that asks for it", () => {
  it("has the type, private but for the address and the expiry", () => {
    const schema = JSON.parse(
      on.at("src/api/email-change/content-types/email-change/schema.json"),
    ) as {
      collectionName: string;
      attributes: Record<string, Record<string, unknown>>;
    };
    expect(schema.collectionName).toBe("email_changes");
    expect(schema.attributes.tokenHash).toMatchObject({ private: true, writable: false });
    expect(schema.attributes.accountStamp).toMatchObject({ private: true, writable: false });
    expect(schema.attributes.owner).toMatchObject({ target: "plugin::users-permissions.user" });
  });

  it("routes its endpoints to generated handlers, which no build leaves to a hand", () => {
    const routes = on.at("src/api/email-change/routes/01-endpoints.ts");
    for (const [name, path] of [
      ["request", "/account/email-change"],
      ["resend", "/account/email-change/resend"],
      ["confirm", "/account/email-change/confirm"],
    ] as const) {
      const file = `src/api/email-change/controllers/${name}-email-change.ts`;
      expect(routes).toContain(`path: "${path}"`);
      expect(on.at(file)).toContain(`emailChanges(strapi, settings).${name}(ctx)`);
      expect(on.files.find((f) => f.path === file)?.mode).toBeUndefined();
      expect(on.at(file)).toContain("@camis:generated");
    }
  });

  it("copies the runtime, its settings beside it", () => {
    const runtime = on.at("src/accounts/email-change.ts");
    expect(runtime).toContain('from "./sessions"');
    expect(runtime).not.toContain('from "./accounts"');
    expect(on.at("src/accounts/sessions.ts")).toContain("export { CONFLICTS, holding,");
    expect(on.at("src/accounts/limits.ts")).toContain("export { counter,");
    const settings = JSON.parse(on.at("src/accounts/email-change.json")) as {
      minutes: number;
      mails: Record<string, unknown>;
    };
    expect(settings.minutes).toBe(30);
    expect(Object.keys(settings.mails).sort()).toEqual(["asked", "changed", "link", "taken"]);
  });

  it("ends a waiting change with the credentials, after the stamps are watched", () => {
    const extension = on.at(EXTENSION);
    expect(extension).toContain(
      'import { guardEmailChanges } from "../../accounts/email-change";\n',
    );
    expect(extension.indexOf("guardEmailChanges(strapi);")).toBeGreaterThan(
      extension.indexOf("guardAccounts(strapi);"),
    );
  });

  it("does so where a protected extension replaces the generated one", () => {
    const { at } = generate(EMAIL_CHANGE_VECTORS_BUNDLE, [EXTENSION]);
    expect(at("src/api/camis-safeguards/index.ts")).toContain("guardEmailChanges(strapi);");
  });

  it("grants every role but public its own, and deletes them with the account", () => {
    expect(on.at(EXTENSION)).toMatch(/"api::email-change.email-change": \[\s*"owner"/);
    const roles = on.at("src/permissions/api-roles.json");
    expect(roles.match(/api::email-change.request-email-change.handle/g)).toHaveLength(2);
    expect(roles).not.toContain("confirm-email-change");
  });

  it("tells the operator its variables", () => {
    const deploy = on.at("DEPLOY.md");
    expect(deploy).toContain("## Changes of address");
    for (const name of ["CAMIS_EMAIL_CHANGE_URL", "CAMIS_EMAIL_CHANGE_PER_HOUR"])
      expect(deploy).toContain(`\`${name}\``);
    expect(deploy).toContain("`camisEmailChangeSweep`");
  });

  it("generates twice the same", () => {
    expect(generate(EMAIL_CHANGE_VECTORS_BUNDLE).files).toEqual(on.files);
  });

  it("writes the handlers as they were", async () => {
    await expect(
      on.at("src/api/email-change/controllers/request-email-change.ts"),
    ).toMatchFileSnapshot("./__golden__/email-change.controller.ts.txt");
    await expect(on.at("src/accounts/email-change.json")).toMatchFileSnapshot(
      "./__golden__/email-change.settings.json.txt",
    );
  });
});

describe("a project with no role to grant it to", () => {
  it("has a gap and nothing else", () => {
    const { paths, gaps } = generate({ ...EMAIL_CHANGE_VECTORS_BUNDLE, roles: [] });
    expect(paths.filter((path) => path.includes("email-change"))).toEqual([]);
    expect(gaps.gaps.filter((g) => g.feature === "emailChange")).toHaveLength(1);
    expect(withEmailChange(EMAIL_CHANGE_VECTORS_BUNDLE).roles).toHaveLength(3);
  });
});
