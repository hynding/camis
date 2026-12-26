import { readFileSync } from "node:fs";
import {
  stableJson,
  trimmedTextSource,
  withMarker,
  type GeneratedFile,
} from "@camis/adapter-kernel";
import {
  fieldApiName,
  isTrimmed,
  type CapabilityGap,
  type Component,
  type ContentType,
  type Field,
  type IrDocument,
} from "@camis/ir-schema";
import { componentUid, strapiNames } from "@camis/strapi-schema";
import {
  accountRegistration,
  I18N_EXTENSION_PATH,
  USERS_PERMISSIONS_EXTENSION_PATH,
} from "./extensions";
import { FAILED_QUERIES_PATH, POPULATE_FILTERS_PATH } from "./accounts";
import type { EndpointGuardMiddlewares } from "./hooks/endpoint-guards";

/** An API module of no content type: Strapi runs its register whatever else a project replaces. */
export const SAFEGUARDS_MODULE_PATH = "src/api/camis-safeguards/index.ts";
const READ_ONLY_PATH = "src/safeguards/read-only.ts";
const LOCALIZATIONS_PATH = "src/safeguards/localizations.ts";
const TRIM_PATH = "src/safeguards/trim.ts";
const TRIMMED_TEXT_PATH = "src/safeguards/trimmed-text.ts";
const REGISTRATIONS_PATH = "src/safeguards/registrations.ts";
const BOOTSTRAP_PATH = "src/permissions/bootstrap.ts";

const runtime = (name: string): string =>
  withMarker(readFileSync(new URL(`./runtime/${name}`, import.meta.url), "utf8"));

/** Each type's attributes the server alone writes, or a client gives only on create, by its uid. */
export const readOnlyRules = (
  doc: IrDocument,
): Record<string, { server: string[]; creation: string[] }> =>
  Object.fromEntries(
    ownTypes(doc)
      .map((ct) => {
        const keys = (writable: unknown): string[] =>
          ct.fields.filter((f) => f.writable === writable).map(fieldApiName);
        return [strapiNames(ct).uid, { server: keys(false), creation: keys("create") }] as const;
      })
      .filter(([, { server, creation }]) => server.length + creation.length > 0),
  );

const ownTypes = (doc: IrDocument): ContentType[] =>
  doc.contentTypes.filter((ct) => ct.builtin === undefined);

/** The uids of the types that keep an entry per locale. */
const localizedTypes = (doc: IrDocument): string[] =>
  ownTypes(doc)
    .filter((ct) => ct.options?.localized === true)
    .map((ct) => strapiNames(ct).uid);

/** The components a holder's fields hold, by name. */
const heldComponents = ({ fields }: ContentType | Component): string[] =>
  fields.flatMap((f) =>
    f.type === "component" ? [f.component] : f.type === "dynamicZone" ? f.components : [],
  );

/** The trimmed attributes by uid, and the uids of the types that hold one, however deep. */
export const trimRules = (
  doc: IrDocument,
): { trimmed: Record<string, string[]>; types: string[] } => {
  const components = new Map(doc.components.map((c) => [c.name, c]));
  const keys = (holder: ContentType | Component): string[] =>
    holder.fields.filter(isTrimmed).map(fieldApiName);
  const holds = (holder: ContentType | Component): boolean =>
    keys(holder).length > 0 ||
    heldComponents(holder).some((name) => {
      const component = components.get(name);
      return component !== undefined && holds(component);
    });
  return {
    trimmed: Object.fromEntries(
      [
        ...ownTypes(doc).map((ct) => [strapiNames(ct).uid, keys(ct)] as const),
        ...doc.components.map((c) => [componentUid(c), keys(c)] as const),
      ].filter(([, attributes]) => attributes.length > 0),
    ),
    types: ownTypes(doc)
      .filter(holds)
      .map((ct) => strapiNames(ct).uid),
  };
};

/** One gap per trimmed e-mail address, whose format Strapi's admin form checks as typed. */
export const trimGaps = (doc: IrDocument): CapabilityGap[] => {
  const gaps = (location: CapabilityGap["location"], fields: readonly Field[]): CapabilityGap[] =>
    fields
      .filter((f) => f.type === "email" && isTrimmed(f))
      .map((f) => ({
        feature: "trimForm",
        location: { ...location, field: f.name },
        severity: "downgrade",
        message: `"${f.name}" is trimmed by the server before it is checked and stored, but Strapi's admin form checks an e-mail address in the browser, which takes off ordinary spaces alone: a no-break or zero-width one at its ends must be taken off by hand there`,
      }));
  return [
    ...ownTypes(doc).flatMap((ct) => gaps({ contentType: ct.name }, ct.fields)),
    ...doc.components.flatMap((c) => gaps({ component: c.name }, c.fields as readonly Field[])),
  ];
};

/** What the project's own files register, which a protected copy of one may drop. */
export interface Registrations {
  /** src/index.ts, when it seeds roles: its content, and whether the roles have a condition. */
  roles: { content: string; conditions: boolean } | undefined;
  /** config/middlewares.ts: the endpoints' guards. */
  endpointGuards: EndpointGuardMiddlewares;
  /** config/server.ts: whether it names scheduled tasks. */
  cron: boolean;
  /** The users-permissions extension: every project's accounts, and what the IR adds to them. */
  users: {
    /** Whether the project has hooks on its accounts. */
    hooked: boolean;
    /** Whether they change their address by a mailed link. */
    emailChange: boolean;
    /** The user's inverses of the relations grants assign. */
    ownerInverses: readonly string[];
    attributes: Record<string, unknown>;
    owned: Record<string, readonly string[]> | undefined;
    onDelete: { guardsUser: boolean } | undefined;
  };
  /** The i18n extension: onDelete as a locale is deleted. */
  localeDeletion: boolean;
}

const SCRIPT = /\.[cm]?[jt]s$/;
const stem = (path: string): string => path.replace(SCRIPT, "");

/** The generated file a protected one replaces as Strapi loads it, whichever script it is in. */
const replaced = (path: string): string =>
  // config/env/<environment>/middlewares.ts is merged over config/middlewares.ts.
  stem(path).replace(/^config\/env\/[^/]+\/(?=middlewares$)/, "config/");

/** One part of the module: what it imports and what its register runs. */
interface Part {
  imports: string[];
  register: string[];
  /** The names it takes from src/safeguards/registrations.ts. */
  keeps?: string[];
}

const literal = (value: unknown): string => stableJson(value).trimEnd();

const rolesPart = ({ conditions }: NonNullable<Registrations["roles"]>): Part => ({
  imports: [
    `import camisBootstrap from "../../permissions/bootstrap";`,
    ...(conditions ? [`import { conditions } from "../../permissions/conditions";`] : []),
  ],
  keeps: ["keepBootstrap"],
  register: [
    "// src/index.ts: the roles, their permissions and conditions, ahead of the project's bootstrap.",
    `keepBootstrap(strapi, camisBootstrap, ${conditions ? "conditions" : "[]"});`,
  ],
});

const usersPart = ({
  hooked,
  emailChange,
  ownerInverses,
  attributes,
  owned,
  onDelete,
}: Registrations["users"]): Part => {
  const accounts = accountRegistration(hooked, emailChange, ownerInverses);
  return {
    imports: [
      ...accounts.imports,
      ...(owned === undefined
        ? []
        : [`import { accountDeletion } from "../../permissions/account-deletion";`]),
    ],
    keeps: [
      ...(Object.keys(attributes).length === 0 ? [] : ["keepUserAttributes"]),
      ...(owned === undefined ? [] : ["keepAccountDeletion"]),
    ],
    register: [
      "// src/extensions/users-permissions: what holds its accounts, and what relations, account",
      "// deletion and onDelete add to it.",
      ...(Object.keys(attributes).length === 0
        ? []
        : [`keepUserAttributes(strapi, ${literal(attributes)});`]),
      ...(owned === undefined
        ? []
        : [`keepAccountDeletion(strapi, accountDeletion(${literal(owned)}));`]),
      ...(onDelete === undefined ? [] : ["guardDeletes(strapi, onDeleteRules);"]),
      ...(onDelete?.guardsUser === true
        ? [
            `strapi.get("services").extend("plugin::users-permissions.user", (service: any) =>`,
            `  guardedUserService(strapi, service, onDeleteRules),`,
            `);`,
          ]
        : []),
      ...accounts.register,
      ...accounts.limits,
    ],
  };
};

const moduleSource = (parts: readonly Part[]): string => {
  const keeps = parts.flatMap((part) => part.keeps ?? []).sort();
  const imports = [
    ...new Set(parts.flatMap((part) => part.imports)),
    ...(keeps.length === 0
      ? []
      : [`import { ${keeps.join(", ")} } from "../../safeguards/registrations";`]),
  ].sort();
  return withMarker(`${imports.join("\n")}

// What the IR holds this project to that no other file of it may drop: Strapi runs this module's
// register whatever src/index.ts, config/ and the plugins' extensions hold.
export default {
  register({ strapi }: { strapi: any }) {
${parts
  .flatMap((part) => part.register)
  .join("\n")
  .split("\n")
  .map((line) => (line === "" ? line : `    ${line}`))
  .join("\n")}
  },
};
`);
};

const rewiredBootstrap = (index: string): string =>
  // The same bootstrap, one folder down.
  index.replaceAll(`from "./permissions/`, `from "./`);

/**
 * The module holding a project to what its other files cannot: the Content Manager to read-only
 * fields and to what a role may read of another locale, and, for each file of the protected folder
 * that replaces one camis registers something in, that registration. No file for a project that
 * needs none.
 */
export const safeguardsPlan = (
  doc: IrDocument,
  registrations: Registrations,
  protectedPaths: readonly string[],
  keptRegistrations: readonly string[],
): GeneratedFile[] => {
  const kept = new Set(keptRegistrations);
  const dropped = new Set(protectedPaths.filter((path) => !kept.has(path)).map(replaced));
  const drops = (path: string): boolean => dropped.has(stem(path));
  const rules = readOnlyRules(doc);
  const readOnly = Object.keys(rules).length > 0;
  const { trimmed, types } = trimRules(doc);
  const trims = types.length > 0;
  const localized = registrations.roles === undefined ? [] : localizedTypes(doc);
  const roles = drops("src/index.ts") ? registrations.roles : undefined;
  const { cors, guards } = registrations.endpointGuards;
  const users = drops(USERS_PERMISSIONS_EXTENSION_PATH);
  const locales = drops(I18N_EXTENSION_PATH) && registrations.localeDeletion;
  const onDeleteNames = [
    ...(users && registrations.users.onDelete !== undefined ? ["guardDeletes"] : []),
    ...(locales ? ["guardedLocaleService"] : []),
    ...(users && registrations.users.onDelete?.guardsUser === true ? ["guardedUserService"] : []),
  ].sort();

  const parts: Part[] = [
    ...(readOnly
      ? [
          {
            imports: [`import { guardReadOnlyFields } from "../../safeguards/read-only";`],
            register: [
              '// Fields stated as writable: false (server) or "create" (creation).',
              `guardReadOnlyFields(strapi, ${literal(rules)});`,
            ],
          },
        ]
      : []),
    ...(trims
      ? [
          {
            imports: [`import { trimTexts } from "../../safeguards/trim";`],
            register: [
              "// Texts stated as trim: true, and the types that hold one.",
              `trimTexts(strapi, ${literal(trimmed)}, ${JSON.stringify(types)});`,
            ],
          },
        ]
      : []),
    ...(localized.length > 0
      ? [
          {
            imports: [`import { tellLocalesAlone } from "../../safeguards/localizations";`],
            register: [
              "// The types that keep locales: an entry's others are told of without their fields.",
              `tellLocalesAlone(strapi, ${JSON.stringify(localized)});`,
            ],
          },
        ]
      : []),
    ...(roles === undefined ? [] : [rolesPart(roles)]),
    ...(drops("config/middlewares.ts") && (cors !== undefined || guards !== undefined)
      ? [
          {
            imports: [],
            keeps: ["keepEndpointGuards"],
            register: [
              "// config/middlewares.ts: the endpoints' guards, ahead of what they guard against.",
              `keepEndpointGuards(strapi, ${JSON.stringify({
                ...(cors === undefined ? {} : { cors: `global::${cors}` }),
                ...(guards === undefined ? {} : { guards: `global::${guards}` }),
              })});`,
            ],
          },
        ]
      : []),
    ...(drops("config/server.ts") && registrations.cron
      ? [
          {
            imports: [`import cronTasks from "../../../config/cron-tasks";`],
            keeps: ["keepCronTasks"],
            register: [
              "// config/server.ts: the scheduled tasks.",
              "keepCronTasks(strapi, cronTasks);",
            ],
          },
        ]
      : []),
    ...(users ? [usersPart(registrations.users)] : []),
    ...(locales
      ? [
          {
            imports: [],
            register: [
              "// src/extensions/i18n: onDelete, as an administrator deletes a locale.",
              `strapi.get("services").extend("plugin::i18n.locales", (service: any) =>`,
              `  guardedLocaleService(strapi, service, onDeleteRules),`,
              `);`,
            ],
          },
        ]
      : []),
    ...(onDeleteNames.length === 0
      ? []
      : [
          {
            imports: [
              `import { ${onDeleteNames.join(", ")} } from "../../on-delete/guard";`,
              `import onDeleteRules from "../../on-delete/rules.json";`,
            ],
            register: [],
          },
        ]),
  ];
  if (parts.length === 0) return [];
  return [
    { path: SAFEGUARDS_MODULE_PATH, content: moduleSource(parts) },
    ...(readOnly ? [{ path: READ_ONLY_PATH, content: runtime("read-only.ts") }] : []),
    ...(localized.length > 0
      ? [{ path: LOCALIZATIONS_PATH, content: runtime("localizations.ts") }]
      : []),
    ...(trims
      ? [
          { path: TRIM_PATH, content: runtime("trim.ts") },
          { path: TRIMMED_TEXT_PATH, content: trimmedTextSource() },
        ]
      : []),
    ...(parts.some((part) => (part.keeps ?? []).length > 0)
      ? [{ path: REGISTRATIONS_PATH, content: runtime("registrations.ts") }]
      : []),
    ...(roles === undefined
      ? []
      : [{ path: BOOTSTRAP_PATH, content: rewiredBootstrap(roles.content) }]),
  ];
};

/** Warns of a file the project says it keeps the registrations of, but does not protect. */
export const keptRegistrationNotices = (
  protectedPaths: readonly string[],
  keptRegistrations: readonly string[],
): string[] =>
  keptRegistrations
    .filter((path) => !protectedPaths.includes(path))
    .map((path) => `keptRegistrations names ${path}, which the protected folder does not hold`);

/** A generated file camis's enforcement runs in, which nothing else can do for a copy of it. */
export interface EnforcingFile {
  path: string;
  /** What a copy that does not keep it stops doing. */
  does: string;
}

/** The generated files a protected copy may not replace unless the project says it keeps them. */
export const enforcingFiles = (
  files: readonly GeneratedFile[],
  guardMiddlewares: EndpointGuardMiddlewares,
  enforcedControllers: ReadonlySet<string>,
): EnforcingFile[] => {
  const guards = new Set(
    Object.values(guardMiddlewares).map((name) => `src/middlewares/${String(name)}.ts`),
  );
  const doing = (path: string): string | undefined => {
    if (path === SAFEGUARDS_MODULE_PATH || path.startsWith("src/safeguards/"))
      return "holds the project to what its other files may drop";
    if (path.startsWith("src/on-delete/")) return "applies the relations' onDelete";
    if (path.startsWith("src/accounts/")) return "holds the project's accounts to camis's rules";
    if (path === FAILED_QUERIES_PATH) return "keeps a failed query's values out of its error";
    if (path === POPULATE_FILTERS_PATH)
      return "holds a populate's filters to what its caller may find";
    if (path.startsWith("src/permissions/")) return "holds and enforces the roles' grants";
    if (path === "src/extensions/upload/strapi-server.ts")
      return "enforces the roles' grants on uploads";
    if (guards.has(path)) return "guards the endpoints";
    if (enforcedControllers.has(path)) return "enforces the roles' grants on the type's API";
    return undefined;
  };
  return files.flatMap((file) => {
    const does = file.mode === "seed" ? undefined : doing(file.path);
    return does === undefined ? [] : [{ path: file.path, does }];
  });
};

/** An `error` gap per protected copy of an enforcing file the project does not say it keeps. */
export const protectedEnforcementGaps = (
  enforcing: readonly EnforcingFile[],
  protectedPaths: readonly string[],
  keptRegistrations: readonly string[],
): CapabilityGap[] => {
  const kept = new Set(keptRegistrations);
  const byStem = new Map(enforcing.map((file) => [stem(file.path), file]));
  return protectedPaths.flatMap((path): CapabilityGap[] => {
    const file = byStem.get(stem(path));
    return file === undefined || kept.has(path)
      ? []
      : [
          {
            feature: "protectedRegistration",
            location: { file: path },
            severity: "error",
            message: `the protected copy replaces the file camis generates, which ${file.does}: remove it, or, where it does all the generated file does, list "${path}" in the target's keptRegistrations`,
          },
        ];
  });
};
