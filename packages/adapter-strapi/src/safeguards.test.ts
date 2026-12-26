import type { GenerateOptions } from "@camis/adapter-kernel";
import type { IrDocument } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { customCodeDoc } from "./__fixtures__/custom-code";
import { onDeleteBundle } from "./__fixtures__/on-delete";
import { QUERY_CHECKS_STUB } from "./__fixtures__/query-checks-stub";
import { ownershipBundle } from "./__fixtures__/ownership";
import { strapiAdapter } from "./generate";

const MODULE = "src/api/camis-safeguards/index.ts";
const USERS_EXTENSION = "src/extensions/users-permissions/strapi-server.ts";
const I18N_EXTENSION = "src/extensions/i18n/strapi-server.ts";

const generate = (bundle: IrBundle, options: Partial<GenerateOptions> = {}) => {
  const result = strapiAdapter.generate(bundle, { projectName: "p", ...options });
  return {
    ...result,
    at: (path: string) => result.files.find((f) => f.path === path)?.content,
    errors: result.gaps.gaps.filter((g) => g.severity === "error"),
  };
};

/** The on-delete bundle with each property an entry per locale, so i18n's extension guards it. */
const localized: IrBundle = {
  ...onDeleteBundle,
  document: {
    ...onDeleteBundle.document,
    contentTypes: onDeleteBundle.document.contentTypes.map((ct) =>
      ct.name === "Property" ? { ...ct, options: { localized: true } } : ct,
    ),
  },
};
const guardedEndpoints: IrBundle = {
  document: {
    ...customCodeDoc,
    schedules: [{ name: "PurgeDrafts", cron: "0 3 * * *" }],
    endpoints: [
      {
        name: "ArticleIngest",
        contentType: "Article",
        method: "POST",
        path: "/articles/:id/ingest",
        public: true,
        throttle: { perMinute: 3 },
        crossOrigin: { headers: ["Content-Type"] },
      },
    ],
  },
  roles: [],
};
const readOnlyDoc: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "Client",
      kind: "collection",
      fields: [
        { type: "string", name: "apiKey", names: { api: "api_key" }, writable: false },
        { type: "string", name: "serial", writable: "create" },
        { type: "string", name: "name" },
      ],
    },
    { name: "Note", kind: "collection", fields: [{ type: "string", name: "title" }] },
  ],
  components: [],
};
const readOnly: IrBundle = { document: readOnlyDoc, roles: [] };

/** Type errors of the module and all it imports, as the project's own build reports them. */
const typeErrors = (files: readonly { path: string; content: string }[]): string[] => {
  const sources = new Map([
    [
      "/project/stubs.d.ts",
      `declare module "@strapi/utils" { export const errors: any; ${QUERY_CHECKS_STUB} }
declare module "node:async_hooks" { export class AsyncLocalStorage<T> { getStore(): T | undefined; run<R>(store: T, fn: () => R): R; } }
declare module "node:crypto" { export const createHmac: any; export const randomBytes: any; }
declare module "@strapi/strapi" { export namespace Core { type Strapi = any; } }
declare const Buffer: any;
declare type Buffer = any;
declare function setTimeout(fn: (value?: any) => void, ms: number): unknown;
declare const process: { env: Record<string, string | undefined> };
`,
    ],
    ...files.map((f) => [`/project/${f.path}`, f.content] as const),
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
    resolveJsonModule: true,
    noEmit: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  host.readFile = (name) => sources.get(name) ?? read(name);
  host.fileExists = (name) => sources.has(name) || ts.sys.fileExists(name);
  host.directoryExists = (name) =>
    [...sources.keys()].some((path) => path.startsWith(`${name}/`)) || ts.sys.directoryExists(name);
  const program = ts.createProgram(["/project/stubs.d.ts", `/project/${MODULE}`], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map(
      (d) => `${d.file?.fileName ?? ""}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`,
    );
};

describe("a project that protects no file camis registers something in", () => {
  it("is generated as before, whatever else it protects", () => {
    for (const bundle of [ownershipBundle, { ...localized, roles: [] }, guardedEndpoints]) {
      const plain = generate(bundle);
      expect(plain.at(MODULE)).toBeUndefined();
      expect(
        generate(bundle, {
          protectedPaths: [
            "src/extensions/email/strapi-server.ts",
            "src/hooks/mine.ts",
            "src/api/event/controllers/ingest-event.ts",
            "README.md",
          ],
        }).files,
      ).toEqual(plain.files);
    }
  });
});

// Each protected copy replaces the generated file whole; what the file registered is registered
// by an API module Strapi runs whatever the copy holds (#156).
describe("a protected copy of a file camis registers something in", () => {
  const protects = (bundle: IrBundle, ...protectedPaths: string[]) => {
    const result = generate(bundle, { protectedPaths });
    expect(result.errors).toEqual([]);
    if (result.at(MODULE) !== undefined) expect(typeErrors(result.files)).toEqual([]);
    return result;
  };

  it("src/index.ts: the roles, their permissions and conditions are still seeded", () => {
    const result = protects(ownershipBundle, "src/index.ts");
    expect(result.at(MODULE)).toContain("keepBootstrap(strapi, camisBootstrap, ");
    expect(result.at("src/permissions/bootstrap.ts")).toBe(
      result.at("src/index.ts")!.replaceAll('from "./permissions/', 'from "./'),
    );
    // The JavaScript file Strapi would load in its place too.
    expect(protects(ownershipBundle, "src/index.js").at(MODULE)).toBe(result.at(MODULE));
  });

  it("src/index.ts of a project with no role has nothing to keep", () => {
    expect(protects(guardedEndpoints, "src/index.ts").at(MODULE)).toBeUndefined();
  });

  it.each(["config/middlewares.ts", "config/env/production/middlewares.ts"])(
    "%s: the endpoints' guards still run",
    (path) => {
      expect(protects(guardedEndpoints, path).at(MODULE)).toContain(
        'keepEndpointGuards(strapi, {"cors":"global::camis_endpoint_cors","guards":"global::camis_endpoint_guards"});',
      );
    },
  );

  it("config/server.ts: the scheduled tasks still run", () => {
    expect(protects(guardedEndpoints, "config/server.ts").at(MODULE)).toContain(
      "keepCronTasks(strapi, cronTasks);",
    );
  });

  it("the users-permissions extension: inverses, account deletion and onDelete still apply", () => {
    const module = protects(localized, USERS_EXTENSION).at(MODULE)!;
    expect(module).toContain("guardDeletes(strapi, onDeleteRules);");
    expect(module).toContain("keepAccountDeletion(strapi, accountDeletion(");
    expect(module).not.toContain("guardedLocaleService");
    const withInverse = protects(
      {
        document: {
          version: 1,
          contentTypes: [
            { name: "User", kind: "collection", builtin: "user", fields: [] },
            {
              name: "Note",
              kind: "collection",
              fields: [
                {
                  type: "relation",
                  name: "owner",
                  relationKind: "manyToOne",
                  target: "User",
                  inverse: "notes",
                  onDelete: "cascade",
                },
              ],
            },
          ],
          components: [],
        },
        roles: [],
      },
      USERS_EXTENSION,
    ).at(MODULE)!;
    expect(withInverse).toContain("keepUserAttributes(strapi, {");
    expect(withInverse).toContain('"notes": {');
    expect(withInverse).toContain("guardedUserService(strapi, service, onDeleteRules)");
  });

  it("the users-permissions extension of any project: what holds its accounts still does", () => {
    const module = protects(guardedEndpoints, USERS_EXTENSION).at(MODULE)!;
    for (const kept of [
      "hideQueryValues(strapi);",
      "guardPopulateFilters(strapi);",
      "guardAccounts(strapi);",
      "guardAddresses(strapi);",
      "limitAccounts(strapi);",
    ])
      expect(module).toContain(kept);
    // Account deletion is limited too, so it is there first.
    const owned = protects(ownershipBundle, USERS_EXTENSION).at(MODULE)!;
    expect(owned.indexOf("keepAccountDeletion(strapi")).toBeLessThan(
      owned.indexOf("limitAccounts(strapi)"),
    );
    expect(owned).not.toContain("runAccountHooks");
  });

  it("the users-permissions extension: the project's hooks on its accounts still run", () => {
    const module = protects(
      {
        document: {
          version: 1,
          contentTypes: [{ name: "User", kind: "collection", builtin: "user", fields: [] }],
          components: [],
          hooks: [
            {
              name: "TellOwner",
              trigger: "afterPasswordChange",
              contentType: "User",
              input: [{ name: "id", type: "integer" }],
              output: [],
            },
          ],
        },
        roles: [],
      },
      USERS_EXTENSION,
    ).at(MODULE)!;
    expect(module).toContain("guardAccounts(strapi, () => runAccountHooks(strapi, accountHooks));");
  });

  it("the i18n extension: onDelete still applies as a locale is deleted", () => {
    const module = protects(localized, I18N_EXTENSION).at(MODULE)!;
    expect(module).toContain("guardedLocaleService(strapi, service, onDeleteRules)");
    expect(module).not.toContain("guardDeletes");
  });

  it("every one of them at once", () => {
    const all = protects(
      {
        document: { ...localized.document, ...pick(guardedEndpoints.document, localized) },
        roles: localized.roles,
      },
      "src/index.ts",
      "config/middlewares.ts",
      "config/server.ts",
      USERS_EXTENSION,
      I18N_EXTENSION,
    ).at(MODULE)!;
    for (const kept of [
      "keepBootstrap(",
      "keepEndpointGuards(",
      "keepCronTasks(",
      "keepAccountDeletion(",
      "guardDeletes(",
      "guardedLocaleService(",
    ])
      expect(all).toContain(kept);
  });

  it("leaves it to a copy the project says keeps them", () => {
    const paths = ["src/index.ts", USERS_EXTENSION];
    const result = generate(ownershipBundle, {
      protectedPaths: paths,
      keptRegistrations: paths,
    });
    expect(result.at(MODULE)).toBeUndefined();
    expect(result.errors).toEqual([]);
  });
});

/** The endpoints and schedules of one document, their type renamed to one the other has. */
const pick = (from: IrDocument, to: IrBundle): Partial<IrDocument> => ({
  schedules: from.schedules,
  endpoints: from.endpoints!.map((e) => ({
    ...e,
    contentType: to.document.contentTypes.at(-1)!.name,
  })),
});

describe("a protected copy of a file nothing can stand in for", () => {
  it.each([
    [ownershipBundle, "src/permissions/api-controller.ts", "grants"],
    [ownershipBundle, "src/api/note/controllers/note.ts", "grants"],
    [ownershipBundle, "src/api/note/controllers/note.js", "grants"],
    [ownershipBundle, "src/extensions/upload/strapi-server.ts", "uploads"],
    [onDeleteBundle, "src/on-delete/rules.json", "onDelete"],
    [guardedEndpoints, "src/middlewares/camis_endpoint_guards.ts", "endpoints"],
    [readOnly, MODULE, "holds the project"],
    [guardedEndpoints, "src/accounts/sessions.ts", "accounts"],
    [guardedEndpoints, "src/accounts/limits.js", "accounts"],
    [guardedEndpoints, "src/database/failed-queries.ts", "failed query"],
    [guardedEndpoints, "src/content-api/populate-filters.ts", "populate"],
  ] as const)("is an error naming the file and what it does: %#", (bundle, path, does) => {
    const { errors } = generate(bundle, { protectedPaths: [path] });
    expect(errors).toMatchObject([
      { feature: "protectedRegistration", location: { file: path }, severity: "error" },
    ]);
    expect(errors[0]!.message).toContain(does);
    expect(errors[0]!.message).toContain("keptRegistrations");
    expect(generate(bundle, { protectedPaths: [path], keptRegistrations: [path] }).errors).toEqual(
      [],
    );
  });

  it("is an error however many other files the project says it keeps", () => {
    const [stated, unstated] = [
      "src/permissions/api-controller.ts",
      "src/api/note/controllers/note.ts",
    ];
    const { errors } = generate(ownershipBundle, {
      protectedPaths: [stated, unstated],
      keptRegistrations: [stated],
    });
    expect(errors.map((e) => e.location)).toEqual([{ file: unstated }]);
  });

  it("warns of a statement about a file that is not protected", () => {
    expect(
      generate(readOnly, { keptRegistrations: ["src/index.ts"] }).notices?.join("\n"),
    ).toContain("keptRegistrations names src/index.ts");
  });
});

// The Content Manager answers a write with the entry's other locales whole, whatever fields the
// role may read; so a project whose roles hold a type that keeps locales has them cut (#165).
describe("a type that keeps locales", () => {
  const roles: IrBundle["roles"] = [
    { name: "editor", grants: [{ contentType: "Property", actions: ["read"] }] },
  ];
  it("has its other locales cut in the Content Manager's answers, whatever is protected", () => {
    for (const protectedPaths of [[], ["src/index.ts", "src/extensions/i18n/strapi-server.ts"]]) {
      const { files, at, errors } = generate({ ...localized, roles }, { protectedPaths });
      expect(at(MODULE)).toContain('tellLocalesAlone(strapi, ["api::property.property"]);');
      expect(at("src/safeguards/localizations.ts")).toContain("export const tellLocalesAlone");
      expect(typeErrors(files)).toEqual([]);
      expect(errors).toEqual([]);
    }
  });
  it("needs none in a project without roles or locales", () => {
    for (const bundle of [
      { ...localized, roles: [] },
      { ...onDeleteBundle, roles },
    ]) {
      const { at } = generate(bundle);
      expect(at("src/safeguards/localizations.ts")).toBeUndefined();
      expect(at(MODULE)).toBeUndefined();
    }
  });
});

// Strapi's Content Manager let an editor change a field only the server writes (#160).
describe("a read-only field", () => {
  it("is held to by the module, by the attribute the type keeps it in", () => {
    const result = generate(readOnly);
    expect(typeErrors(result.files)).toEqual([]);
    const module = result.at(MODULE)!;
    expect(module).toContain("guardReadOnlyFields(strapi, {");
    expect(module).toContain('"api::client.client"');
    expect(module).toContain('"api_key"');
    expect(module).toContain('"serial"');
    expect(module).not.toContain("api::note.note");
    // The runtime's errors are Strapi's, of a package the project then depends on.
    expect(JSON.parse(result.at("package.json")!)).toMatchObject({
      dependencies: { "@strapi/utils": expect.any(String) as string },
    });
  });
});

describe("a text stated as trimmed", () => {
  const trimDoc: IrDocument = {
    version: 1,
    contentTypes: [
      {
        name: "Note",
        kind: "collection",
        fields: [
          { type: "string", name: "shortTitle", trim: true, pattern: "^[a-z]+$" },
          { type: "text", name: "body", trim: true },
        ],
      },
      {
        name: "Page",
        kind: "collection",
        fields: [{ type: "dynamicZone", name: "blocks", components: ["Card"] }],
      },
      { name: "Tag", kind: "collection", fields: [{ type: "string", name: "label" }] },
    ],
    components: [
      {
        name: "Card",
        fields: [{ type: "component", name: "link", component: "Link", repeatable: false }],
      },
      { name: "Link", fields: [{ type: "email", name: "contact", trim: true }] },
    ],
  };

  it("is trimmed on every type that holds one, in a component of a component too", () => {
    const result = generate({ document: trimDoc, roles: [] });
    expect(typeErrors(result.files)).toEqual([]);
    const module = result.at(MODULE)!.replace(/\s+/g, " ");
    expect(module).toContain('import { trimTexts } from "../../safeguards/trim";');
    expect(module).toMatch(/"api::note\.note": \[ "shortTitle", "body" \]/);
    expect(module).toMatch(/\.link": \[ "contact" \]/);
    expect(module).toContain('["api::note.note","api::page.page"]');
    expect(module).not.toContain("api::tag");
    expect(result.at("src/safeguards/trimmed-text.ts")).toContain("export const trimmedText");
  });

  it("is reported where Strapi's form checks an address as typed", () => {
    const { gaps } = generate({ document: trimDoc, roles: [] }).gaps;
    expect(
      gaps.filter((g) => g.feature === "trimForm").map((g) => [g.severity, g.location]),
    ).toEqual([["downgrade", { component: "Link", field: "contact" }]]);
  });
});
