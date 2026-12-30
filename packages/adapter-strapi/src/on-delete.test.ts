import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { materialize, mirrorProtected, TS_MARKER } from "@camis/adapter-kernel";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "./generate";
import { onDeleteBundle } from "./__fixtures__/on-delete";
import { ownershipBundle } from "./__fixtures__/ownership";
import { QUERY_CHECKS_STUB } from "./__fixtures__/query-checks-stub";
import { ON_DELETE_GUARD_PATH, ON_DELETE_RULES_PATH } from "./on-delete";
import { I18N_EXTENSION_PATH, USERS_PERMISSIONS_EXTENSION_PATH } from "./extensions";
import { SRC_INDEX_TS } from "./skeleton/templates";

// A relation's onDelete (#100, #155). Strapi keeps every relation in a link table whose rows go
// with either entry, so deleting the linked entry leaves its dependents unlinked: setNull is what
// Strapi does already. restrict and cascade are applied by the project itself, in a document
// service middleware every delete through Strapi passes, and in users-permissions' user service,
// which deletes an account without the document service.

const generated = (bundle: IrBundle, projectName = "properties") =>
  strapiAdapter.generate(bundle, { projectName });
const result = generated(onDeleteBundle);
const file = (path: string, files = result.files): string => {
  const f = files.find((x) => x.path === path);
  if (f === undefined) throw new Error(`not generated: ${path}`);
  return f.content;
};

const shelves = (
  options: { localized?: boolean; draftPublish?: boolean } = {},
  onDelete: "restrict" | "cascade" = "cascade",
): IrBundle => ({
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Shelf",
        kind: "collection",
        ...(Object.keys(options).length === 0 ? {} : { options }),
        fields: [{ type: "string", name: "name" }],
      },
      {
        name: "Box",
        kind: "collection",
        fields: [
          { type: "relation", name: "shelf", relationKind: "manyToOne", target: "Shelf", onDelete },
          {
            type: "relation",
            name: "label",
            relationKind: "manyToOne",
            target: "Shelf",
            onDelete: "setNull",
          },
        ],
      },
    ],
    components: [],
  },
  roles: [],
});

describe("a relation's onDelete, on Strapi", () => {
  it("keeps the relation a plain attribute in its schema", () => {
    const schema = JSON.parse(file("src/api/event/content-types/event/schema.json")) as {
      attributes: Record<string, unknown>;
    };
    expect(schema.attributes.property).toEqual({
      type: "relation",
      relation: "manyToOne",
      target: "api::property.property",
    });
  });

  it("generates the on-delete fixture with no error gap", () => {
    expect(result.gaps.gaps.filter((g) => g.severity === "error")).toEqual([]);
  });

  it("reports for restrict and cascade only the deletes that bypass the document service and the services it guards", () => {
    const gaps = result.gaps.gaps.filter((g) => g.feature === "onDelete");
    expect(gaps.map((g) => [g.severity, g.location])).toEqual([
      ["downgrade", { contentType: "Event", field: "property" }],
      ["downgrade", { contentType: "Contract", field: "property" }],
      ["downgrade", { contentType: "Contract", field: "event" }],
      ["downgrade", { contentType: "Task", field: "parent" }],
      ["downgrade", { contentType: "Task", field: "milestone" }],
      ["downgrade", { contentType: "Milestone", field: "task" }],
    ]);
    expect(gaps[0]!.message).toBe(
      "\"property\" states onDelete: cascade, which the project applies to every delete through Strapi's document service (its content API, Content Manager and account deletion), users-permissions' user service and i18n's delete of a locale; a delete that bypasses them only unlinks the entries that link to it: a query engine call such as strapi.db.query(uid).delete(), a data transfer import (strapi import, strapi transfer), SQL, and Strapi's own removal, on the boot after a type stops keeping locales or drafts, of its entries in locales other than the default or of its drafts",
    );
  });

  it("lists, by the type deleted, the relations that restrict or cascade its delete", async () => {
    expect(JSON.parse(file(ON_DELETE_RULES_PATH))).toEqual({
      "api::milestone.milestone": [
        { uid: "api::task.task", field: "milestone", onDelete: "cascade" },
      ],
      "api::event.event": [{ uid: "api::contract.contract", field: "event", onDelete: "cascade" }],
      "api::property.property": [
        { uid: "api::event.event", field: "property", onDelete: "cascade" },
        { uid: "api::contract.contract", field: "property", onDelete: "restrict" },
      ],
      "api::task.task": [
        { uid: "api::task.task", field: "parent", onDelete: "cascade" },
        { uid: "api::milestone.milestone", field: "task", onDelete: "cascade" },
      ],
    });
    await expect(file(ON_DELETE_RULES_PATH)).toMatchFileSnapshot(
      "./__golden__/on-delete/rules.json",
    );
  });

  it("names each relation by the attribute Strapi keeps it in, and each type by its uid", async () => {
    // A relation's API name is its attribute's; a type's plural and table name are not its uid.
    const renamed = shelves();
    const [shelf, box] = renamed.document.contentTypes;
    const bundle: IrBundle = {
      ...renamed,
      document: {
        ...renamed.document,
        contentTypes: [
          { ...shelf!, names: { plural: "Shelves", collection: "storage_shelves" } },
          {
            ...box!,
            names: { plural: "Boxes", collection: "storage_boxes" },
            fields: box!.fields.map((f) =>
              f.name === "shelf" ? { ...f, names: { api: "shelf_ref" } } : f,
            ),
          },
        ],
      },
    };
    const files = generated(bundle, "shelves").files;
    const schema = JSON.parse(file("src/api/box/content-types/box/schema.json", files)) as {
      attributes: Record<string, unknown>;
    };
    expect(Object.keys(schema.attributes)).toContain("shelf_ref");
    const rules = file(ON_DELETE_RULES_PATH, files);
    expect(JSON.parse(rules)).toEqual({
      "api::shelf.shelf": [{ uid: "api::box.box", field: "shelf_ref", onDelete: "cascade" }],
    });
    await expect(rules).toMatchFileSnapshot("./__golden__/on-delete/renamed.rules.json");
  });

  it("copies the runtime that applies them, marked", () => {
    const runtime = file(ON_DELETE_GUARD_PATH);
    expect(runtime.startsWith(TS_MARKER)).toBe(true);
    expect(runtime).toContain(
      readFileSync(new URL("./runtime/on-delete.ts", import.meta.url), "utf8"),
    );
  });

  it("registers the document service middleware with users-permissions, not in src/index.ts", async () => {
    const extension = file(USERS_PERMISSIONS_EXTENSION_PATH);
    expect(extension).toContain('import { guardDeletes } from "../../on-delete/guard";');
    expect(extension).toContain('import onDeleteRules from "../../on-delete/rules.json";');
    expect(extension).toContain("guardDeletes(strapi, onDeleteRules);");
    await expect(extension).toMatchFileSnapshot(
      "./__golden__/on-delete/registered.strapi-server.ts.txt",
    );
    // src/index.ts is the project's own as a project without the rules has it.
    expect(file("src/index.ts")).not.toContain("on-delete");
    const bare = generated(shelves()).files;
    expect(file("src/index.ts", bare)).toBe(SRC_INDEX_TS);
    expect(file(USERS_PERMISSIONS_EXTENSION_PATH, bare)).toContain(
      "guardDeletes(strapi, onDeleteRules);",
    );
  });

  it("keeps the registration when the protected folder replaces src/index.ts", async () => {
    const root = mkdtempSync(join(tmpdir(), "camis-on-delete-protected-"));
    try {
      const out = join(root, "out");
      const own = join(root, "protected");
      mkdirSync(join(own, "src"), { recursive: true });
      writeFileSync(
        join(own, "src/index.ts"),
        "export default {\n  register() {},\n  bootstrap() {\n    // the project's own\n  },\n};\n",
      );
      await materialize(result, out);
      await mirrorProtected(own, out, result.manifest.files);
      expect(readFileSync(join(out, "src/index.ts"), "utf8")).toContain("the project's own");
      expect(readFileSync(join(out, USERS_PERMISSIONS_EXTENSION_PATH), "utf8")).toContain(
        "guardDeletes(strapi, onDeleteRules);",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("tells the operator in DEPLOY.md which deletes it covers and which it cannot", async () => {
    const deploy = file("DEPLOY.md");
    expect(deploy).toContain("## A relation's onDelete");
    expect(deploy).toContain("strapi.db.query(uid).delete()");
    await expect(deploy).toMatchFileSnapshot("./__golden__/on-delete/DEPLOY.md");
    expect(
      generated(ownershipBundle, "notes").files.find((f) => f.path === "DEPLOY.md")?.content,
    ).not.toContain("onDelete");
  });

  it("depends on @strapi/utils, whose HttpError the refusal is", () => {
    const pkg = JSON.parse(file("package.json")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["@strapi/utils"]).toBe(pkg.dependencies["@strapi/strapi"]);
  });

  it("emits none of it for a project stating no restrict or cascade", () => {
    const plain = generated(ownershipBundle, "notes");
    const paths = plain.files.map((f) => f.path);
    expect(paths).not.toContain(ON_DELETE_RULES_PATH);
    expect(paths).not.toContain(ON_DELETE_GUARD_PATH);
    expect(file("src/index.ts", plain.files)).not.toContain("on-delete");
    const setNull = generated(shelves(), "shelves");
    expect(setNull.gaps.gaps.filter((g) => g.location.field === "label")).toEqual([]);
  });

  it("guards users-permissions' removal of an account the IR's relations restrict or cascade from", async () => {
    const signed: IrBundle = {
      ...onDeleteBundle,
      document: {
        ...onDeleteBundle.document,
        contentTypes: onDeleteBundle.document.contentTypes.map((ct) =>
          ct.name === "Contract"
            ? {
                ...ct,
                fields: [
                  ...ct.fields,
                  {
                    type: "relation" as const,
                    name: "signer",
                    relationKind: "manyToOne" as const,
                    target: "User",
                    onDelete: "restrict" as const,
                  },
                ],
              }
            : ct,
        ),
      },
    };
    const files = generated(signed).files;
    expect(JSON.parse(file(ON_DELETE_RULES_PATH, files))).toMatchObject({
      "plugin::users-permissions.user": [
        { uid: "api::contract.contract", field: "signer", onDelete: "restrict" },
      ],
    });
    const extension = file("src/extensions/users-permissions/strapi-server.ts", files);
    expect(extension).toContain(
      'import { guardDeletes, guardedUserService } from "../../on-delete/guard";',
    );
    expect(extension).toContain(
      "guardedUserService(deps.strapi, user(deps) as any, onDeleteRules);",
    );
    await expect(extension).toMatchFileSnapshot(
      "./__golden__/on-delete/users-permissions.strapi-server.ts.txt",
    );
    // With no relation into the user, the extension registers the middleware alone.
    expect(file("src/extensions/users-permissions/strapi-server.ts")).not.toContain(
      "guardedUserService",
    );
  });

  it("reports a locale's delete, which cascades nothing, where the deleted type keeps locales", () => {
    const gaps = generated(shelves({ localized: true })).gaps.gaps.filter(
      (g) => g.feature === "onDeleteLocale",
    );
    expect(gaps.map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "downgrade",
        { contentType: "Box", field: "shelf" },
        '"shelf" cascades from "Shelf", which keeps an entry per locale: deleting one of its locales while another remains deletes no entry that links to it, and Strapi unlinks those linked to that locale\'s entry',
      ],
    ]);
    // A restrict refuses a locale's delete as it does the entry's, so it loses nothing.
    expect(
      generated(shelves({ localized: true }, "restrict")).gaps.gaps.filter(
        (g) => g.feature === "onDeleteLocale",
      ),
    ).toEqual([]);
  });

  it("reports unpublishing and discarding a draft, which delete a version and not the entry", () => {
    const gaps = generated(shelves({ draftPublish: true }, "restrict")).gaps.gaps.filter(
      (g) => g.feature === "onDeleteVersion",
    );
    expect(gaps.map((g) => [g.severity, g.location, g.message])).toEqual([
      [
        "downgrade",
        { contentType: "Box", field: "shelf" },
        '"Shelf" keeps a draft and a published version: unpublishing it or discarding its draft removes one version, not the entry, so "shelf" (onDelete: restrict) neither refuses it nor deletes an entry, and Strapi unlinks those linked to that version',
      ],
    ]);
  });

  it("regenerates identically", () => {
    expect(generated(onDeleteBundle)).toEqual(result);
  });

  it("guards i18n's delete of a locale where a type the rules name keeps locales", async () => {
    const files = generated(shelves({ localized: true })).files;
    const extension = file(I18N_EXTENSION_PATH, files);
    expect(extension).toContain('import { guardedLocaleService } from "../../on-delete/guard";');
    expect(extension).toContain(
      "plugin.services.locales = (deps) => guardedLocaleService(deps.strapi, locales(deps), onDeleteRules);",
    );
    await expect(extension).toMatchFileSnapshot("./__golden__/on-delete/i18n.strapi-server.ts.txt");
    // No type the rules name keeps locales: i18n is left as it is.
    expect(result.files.map((f) => f.path)).not.toContain(I18N_EXTENSION_PATH);
  });

  it("emits files that compile under the generated project's tsconfig", () => {
    expect(compileErrors(result.files)).toEqual([]);
    expect(compileErrors(generated(shelves({ localized: true })).files)).toEqual([]);
  });
});

const STUBS = `declare module "@strapi/utils" {
  export const errors: { HttpError: { prototype: Error }; ValidationError: new (message: string, details?: unknown) => Error; ApplicationError: new (message: string) => Error; RateLimitError: new (message?: string) => Error; UnauthorizedError: new (message: string) => Error };
  ${QUERY_CHECKS_STUB}
}
declare const process: { env: Record<string, string | undefined> };
declare function setTimeout(callback: () => void, ms: number): unknown;
declare class Buffer { static concat(chunks: Buffer[]): Buffer; static from(value: string, encoding: string): Buffer; readonly length: number; toString(encoding: string): string; }
declare module "node:crypto" { export const createHmac: any; export function randomBytes(size: number): Buffer; }
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> { getStore(): T | undefined; run<R>(store: T, callback: () => R): R; }
}
`;

/** What tsc says of src/index.ts, the plugins' extensions and what they import, as the project's tsconfig compiles them. */
const compileErrors = (files: readonly { path: string; content: string }[]): string[] => {
  const sources = new Map<string, string>([["/project/stubs.d.ts", STUBS]]);
  const extension = /^src\/extensions\/[^/]+\/strapi-server\.ts$/;
  for (const f of files)
    if (
      f.path === "src/index.ts" ||
      extension.test(f.path) ||
      /^src\/(accounts|content-api|database|permissions|on-delete)\//.test(f.path)
    )
      sources.set(`/project/${f.path}`, f.content);
  const roots = [
    "/project/stubs.d.ts",
    "/project/src/index.ts",
    `/project/${ON_DELETE_GUARD_PATH}`,
    ...files.filter((f) => extension.test(f.path)).map((f) => `/project/${f.path}`),
  ];
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    target: ts.ScriptTarget.ES2019,
    lib: ["lib.es2020.d.ts"],
    strict: false,
    noImplicitThis: true,
    esModuleInterop: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  host.readFile = (name) => sources.get(name) ?? read(name);
  host.fileExists = (name) => sources.has(name) || ts.sys.fileExists(name);
  host.directoryExists = (name) =>
    [...sources.keys()].some((path) => path.startsWith(`${name}/`)) || ts.sys.directoryExists(name);
  const program = ts.createProgram(roots, options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map(
      (d) => `${d.file?.fileName ?? ""}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`,
    );
};
