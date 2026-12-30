import ts from "typescript";
import { describe, expect, it } from "vitest";
import { TS_MARKER } from "@camis/adapter-kernel";
import { strapiAdapter } from "../generate";
import { ownershipBundle } from "../__fixtures__/ownership";
import { QUERY_CHECKS_STUB } from "../__fixtures__/query-checks-stub";
import {
  ACCOUNT_DELETION_ACTION,
  ACCOUNT_DELETION_PATH,
  accountDeletionPlan,
} from "./account-deletion";
import {
  ACCOUNT_ADDRESSES_PATH,
  ACCOUNT_LIMITS_PATH,
  ACCOUNT_SESSIONS_PATH,
  ACCOUNT_WEBHOOKS_PATH,
  FAILED_QUERIES_PATH,
  POPULATE_FILTERS_PATH,
} from "../accounts";

const EXTENSION = "src/extensions/users-permissions/strapi-server.ts";
const result = strapiAdapter.generate(ownershipBundle, { projectName: "notes" });
const file = (path: string, files = result.files): string => {
  const f = files.find((x) => x.path === path);
  if (!f) throw new Error(`not generated: ${path}`);
  return f.content;
};

describe("DELETE /api/users/me on Strapi", () => {
  it("deletes the rows of each type whose grants assign a relation from user.id", () => {
    expect(accountDeletionPlan(ownershipBundle.document, ownershipBundle.roles).owned).toEqual({
      "api::note.note": ["owner"],
    });
  });
  // Ahead of DELETE /users/:id, which would take "me" for an id.
  it("is routed ahead of users-permissions' own user routes, behind its rateLimit", async () => {
    const extension = file(EXTENSION);
    expect(extension).toContain(
      'import { accountDeletion } from "../../permissions/account-deletion";',
    );
    expect(extension).toContain("plugin.controllers.user.destroyMe = accountDeletion(OWNED);");
    expect(extension).toContain('plugin.routes["content-api"].routes.unshift({');
    expect(extension).toContain('handler: "user.destroyMe"');
    expect(extension).toContain(
      'config: { prefix: "", middlewares: ["plugin::users-permissions.rateLimit"] },',
    );
    await expect(extension).toMatchFileSnapshot(
      "../__golden__/ownership/users-permissions.strapi-server.ts.txt",
    );
  });
  it("copies the runtime that deletes the account, marked", () => {
    const runtime = file(ACCOUNT_DELETION_PATH);
    expect(runtime.startsWith(TS_MARKER)).toBe(true);
    expect(runtime).toContain("export const accountDeletion =");
  });
  it("grants its action to every role of the IR but public", () => {
    const apiRoles = JSON.parse(file("src/permissions/api-roles.json")) as { session: string[] };
    expect(apiRoles.session).toEqual([ACCOUNT_DELETION_ACTION]);
    expect(file("src/index.ts")).toContain(
      'for (const r of apiRoles.roles) if (r.type !== "public") await grant(r.type, [...r.actions, ...apiRoles.session]);',
    );
  });
  it("reports an administrator's delete and a new account's undeclared role", () => {
    const gaps = result.gaps.gaps.filter((g) => g.feature.startsWith("accountDeletion"));
    expect(gaps.map((g) => g.feature)).toEqual([
      "accountDeletionAdminDelete",
      "accountDeletionRole",
    ]);
    expect(gaps.every((g) => g.severity === "downgrade")).toBe(true);
  });
  it("names no undeclared role when the IR declares authenticated", () => {
    const roles = [...ownershipBundle.roles, { name: "authenticated", grants: [] }];
    const gaps = accountDeletionPlan(ownershipBundle.document, roles).gaps.map((g) => g.feature);
    expect(gaps).not.toContain("accountDeletionRole");
  });
  it("is not served without roles, which a gap says", () => {
    const plain = strapiAdapter.generate(
      { document: ownershipBundle.document, roles: [] },
      { projectName: "notes" },
    );
    expect(plain.files.map((f) => f.path)).not.toContain(ACCOUNT_DELETION_PATH);
    expect(plain.gaps.gaps.filter((g) => g.feature.startsWith("accountDeletion"))).toEqual([
      expect.objectContaining({ feature: "accountDeletion", severity: "downgrade" }),
    ]);
  });
  // The generated project's tsconfig sets noEmitOnError, so a type error stops Strapi building.
  it("compiles under the generated project's tsconfig", () => {
    const sources = new Map([
      ...[
        EXTENSION,
        ACCOUNT_DELETION_PATH,
        ACCOUNT_SESSIONS_PATH,
        ACCOUNT_ADDRESSES_PATH,
        ACCOUNT_LIMITS_PATH,
        ACCOUNT_WEBHOOKS_PATH,
        FAILED_QUERIES_PATH,
        POPULATE_FILTERS_PATH,
      ].map((path) => [`/project/${path}`, file(path)] as const),
      [
        "/project/stubs.d.ts",
        `declare module "@strapi/utils" { export const errors: { ValidationError: new (message: string, details?: unknown) => Error; ApplicationError: new (message: string) => Error; RateLimitError: new (message?: string) => Error; UnauthorizedError: new (message: string) => Error }; ${QUERY_CHECKS_STUB} }`,
      ],
    ]);
    const options: ts.CompilerOptions = {
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      target: ts.ScriptTarget.ES2019,
      lib: ["lib.es2020.d.ts"],
      strict: false,
      noImplicitThis: true,
      esModuleInterop: true,
      skipLibCheck: true,
      noEmit: true,
      types: ["node"],
      typeRoots: [new URL("../../../../node_modules/@types", import.meta.url).pathname],
    };
    const host = ts.createCompilerHost(options);
    const read = host.readFile.bind(host);
    host.readFile = (name) => sources.get(name) ?? read(name);
    host.fileExists = (name) => sources.has(name) || ts.sys.fileExists(name);
    host.directoryExists = (name) =>
      [...sources.keys()].some((path) => path.startsWith(`${name}/`)) ||
      ts.sys.directoryExists(name);
    const program = ts.createProgram([...sources.keys()], options, host);
    const messages = ts
      .getPreEmitDiagnostics(program)
      .map(
        (d) => `${d.file?.fileName ?? ""}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`,
      );
    expect(messages).toEqual([]);
  });
  it("regenerates the same files", () => {
    expect(strapiAdapter.generate(ownershipBundle, { projectName: "notes" }).files).toEqual(
      result.files,
    );
  });
});
