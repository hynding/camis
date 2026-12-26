import { stableJson, type GeneratedFile } from "@camis/adapter-kernel";

export const USERS_PERMISSIONS_EXTENSION_PATH = "src/extensions/users-permissions/strapi-server.ts";
export const I18N_EXTENSION_PATH = "src/extensions/i18n/strapi-server.ts";

/** What holds every project's accounts: the names a file two folders below src/ imports, and its lines. */
export interface AccountRegistration {
  imports: string[];
  /** Ahead of what account deletion adds, which the last ones limit. */
  register: string[];
  limits: string[];
}

/**
 * What the users-permissions extension registers for the accounts, and camis's safeguards module
 * where a project's protected copy replaces the extension: each is registered once, whichever asks.
 */
export const accountRegistration = (
  /** Whether the project has hooks on its accounts. */
  hooked: boolean,
  /** Whether its accounts change their address by a mailed link. */
  emailChange = false,
  /** The user's inverses of the relations grants assign, which no request writes. */
  ownerInverses: readonly string[] = [],
): AccountRegistration => ({
  imports: [
    `import { guardAddresses } from "../../accounts/addresses";`,
    ...(emailChange ? [`import { guardEmailChanges } from "../../accounts/email-change";`] : []),
    ...(hooked ? [`import { accountHooks } from "../../accounts/hooks";`] : []),
    `import { limitAccounts } from "../../accounts/limits";`,
    ...(hooked ? [`import { runAccountHooks } from "../../accounts/run-hooks";`] : []),
    ...(ownerInverses.length === 0
      ? []
      : [`import { dropOwnerInverses } from "../../accounts/owner-inverses";`]),
    `import { guardAccounts } from "../../accounts/sessions";`,
    `import { limitAccountWebhooks } from "../../accounts/webhooks";`,
    `import { guardPopulateFilters } from "../../content-api/populate-filters";`,
    `import { hideQueryValues } from "../../database/failed-queries";`,
  ],
  register: [
    "// A failed query's error holds none of its values, whoever logs or answers it.",
    "hideQueryValues(strapi);",
    "// A populate filters and sorts only through what its caller may find.",
    "guardPopulateFilters(strapi);",
    "// A change of an account's password or address ends its sessions.",
    hooked
      ? "guardAccounts(strapi, () => runAccountHooks(strapi, accountHooks));"
      : "guardAccounts(strapi);",
    ...(emailChange
      ? [
          "// It ends a change of address that waits for its link, too.",
          "guardEmailChanges(strapi);",
        ]
      : []),
    "// An account is given only an address every mailer and database reads alike.",
    "guardAddresses(strapi);",
    "// What its owner or a guest writes of it is sent to the webhooks that name accounts alone.",
    "limitAccountWebhooks(strapi);",
    ...(ownerInverses.length === 0
      ? []
      : [
          "// The user API writes no owner a grant assigns, from the user's side of the relation.",
          `dropOwnerInverses(strapi, ${JSON.stringify(ownerInverses)});`,
        ]),
  ],
  limits: [
    "// What is asked of one account is limited, where CAMIS_*_PER_HOUR say so.",
    "limitAccounts(strapi);",
  ],
});

// Indent an emitted JSON block to sit inside a function body, without touching its first line.
const indented = (json: string): string =>
  json
    .trimEnd()
    .split("\n")
    .map((line, i) => (i === 0 || line === "" ? line : `  ${line}`))
    .join("\n");

/**
 * The users-permissions extension every project has: it ends an account's sessions with a change
 * of its credentials, keeps a failed query's values out of its error and holds a populate's filters
 * to the caller's grants (./accounts.ts), and gives
 * the plugin's `user` content type the inverse attributes an IR relation names on it.
 *
 * That content type belongs to a plugin, so this generator writes no schema.json for it and has
 * nowhere else to put the inverse. Strapi refuses to boot on the resulting dangling `inversedBy`,
 * and a relation Strapi does not know is two-sided also loses the `_ord` column its link table
 * needs. Strapi's shallow-merges a `content-types/**\/schema.json` extension over the plugin's
 * own — which would mean restating the whole user schema — so the `strapi-server` hook, which
 * mutates the loaded plugin, is the form that stays version-independent.
 */
export const usersPermissionsExtensionFile = (
  attributes: Record<string, unknown>,
  owned?: Record<string, readonly string[]>,
  /** The relations' restrict and cascade, if any, and whether any is into the user. */
  onDelete?: { guardsUser: boolean },
  /** Whether the project has hooks on its accounts. */
  hooked = false,
  /** Whether its accounts change their address by a mailed link. */
  emailChange = false,
  ownerInverses: readonly string[] = [],
): GeneratedFile => {
  const accounts = accountRegistration(hooked, emailChange, ownerInverses);
  const lines = [
    // Ahead of the accounts' own middleware, which opens the transaction of a user's delete:
    // guardDeletes starts one that met a deadlock again only while the transaction is its own.
    ...(onDelete === undefined
      ? []
      : [
          "// A relation's restrict and cascade, applied to every delete through the document service.",
          "guardDeletes(strapi, onDeleteRules);",
        ]),
    ...accounts.register,
    ...accounts.limits,
  ];
  return {
    path: USERS_PERMISSIONS_EXTENSION_PATH,
    content: `// @camis:generated — do not edit; regenerated by camis
${accounts.imports.join("\n")}
${owned === undefined ? "" : accountDeletionImport}${onDelete === undefined ? "" : onDeleteImport(onDelete.guardsUser)}
interface UsersPermissionsPlugin {
  register?: (deps: { strapi: any }) => unknown;
  contentTypes: { user: { schema: { attributes: Record<string, unknown> } } };${owned === undefined ? "" : accountDeletionTypes}${onDelete?.guardsUser === true ? userServiceTypes : ""}
}
${owned === undefined ? "" : ownedConstant(owned)}
export default (plugin: UsersPermissionsPlugin): UsersPermissionsPlugin => {
  const { register } = plugin;
  plugin.register = async (deps) => {
    const { strapi } = deps;
${lines.map((line) => `    ${line}`).join("\n")}
    await register?.(deps);
  };
${
  Object.keys(attributes).length === 0
    ? ""
    : `\n  Object.assign(plugin.contentTypes.user.schema.attributes, ${indented(stableJson(attributes))});\n`
}${owned === undefined ? "" : accountDeletionRoute}${onDelete?.guardsUser === true ? userGuard : ""}  return plugin;
};
`,
  };
};

const accountDeletionImport = `import { accountDeletion } from "../../permissions/account-deletion";
`;

const accountDeletionTypes = `
  controllers: { user: Record<string, unknown> };
  routes: { "content-api": { routes: Record<string, unknown>[] } };`;

const userServiceTypes = `
  services: { user: (deps: { strapi: any }) => any };`;

/** The rows a user owns: each owned type's uid and the attributes its grants assign. */
const ownedConstant = (owned: Record<string, readonly string[]>): string => `
// The rows an account owns, deleted with it: each type's attributes a grant assigns from the user.
const OWNED: Record<string, readonly string[]> = ${stableJson(owned).trimEnd()};
`;

// Ahead of DELETE /users/:id, which would otherwise take "me" for an id. Its action,
// plugin::users-permissions.user.destroyMe, is granted to every role of the IR but public.
const accountDeletionRoute = `
  // DELETE /api/users/me: the session's own account, with the rows it owns, behind the
  // change-password throttle (users-permissions' rateLimit).
  plugin.controllers.user.destroyMe = accountDeletion(OWNED);
  plugin.routes["content-api"].routes.unshift({
    method: "DELETE",
    path: "/users/me",
    handler: "user.destroyMe",
    config: { prefix: "", middlewares: ["plugin::users-permissions.rateLimit"] },
  });
`;

const onDeleteImport = (guardsUser: boolean): string =>
  `import { ${guardsUser ? "guardDeletes, guardedUserService" : "guardDeletes"} } from "../../on-delete/guard";
import onDeleteRules from "../../on-delete/rules.json";
`;

// The user service's remove deletes an account through the query engine, past the document
// service's middleware: DELETE /api/users/:id and account deletion's DELETE /api/users/me.
const userGuard = `
  // A relation's restrict and cascade from the user, applied when users-permissions removes one.
  const user = plugin.services.user;
  plugin.services.user = (deps: { strapi: any }) =>
    guardedUserService(deps.strapi, user(deps) as any, onDeleteRules);
`;

/**
 * The i18n extension that applies a relation's restrict and cascade when an administrator deletes
 * a locale: i18n's locales service deletes every entry in it through the query engine, past the
 * document service's middleware.
 */
export const i18nExtensionFile = (): GeneratedFile => ({
  path: I18N_EXTENSION_PATH,
  content: `// @camis:generated — do not edit; regenerated by camis
import { guardedLocaleService } from "../../on-delete/guard";
import onDeleteRules from "../../on-delete/rules.json";

interface I18nPlugin {
  services: { locales: (deps: { strapi: any }) => any };
}

export default (plugin: I18nPlugin): I18nPlugin => {
  // A relation's restrict and cascade, applied when an administrator deletes a locale.
  const locales = plugin.services.locales;
  plugin.services.locales = (deps) => guardedLocaleService(deps.strapi, locales(deps), onDeleteRules);
  return plugin;
};
`,
});
