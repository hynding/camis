import { fileURLToPath } from "node:url";

/** Where adapter-filament keeps the vectors it recorded from strapi-php. */
export const VECTOR_FIXTURES = fileURLToPath(
  new URL("../../adapter-filament/src/strapi-api/__fixtures__/", import.meta.url),
);

export type Runner = "populate" | "auth" | "mcp" | "rest";
export type Helper = "webhook-receiver" | "oauth-provider";

/** One recorded vector file, replayed against a fresh strapi-php oracle. Paths are under VECTOR_FIXTURES. */
export type Suite = {
  name: string;
  runner: Runner;
  vectors: string;
  /** Defaults to the vectors file with `.expected.json`; the REST runner has none. */
  expected?: string;
  /** The auth runner's base: the Content API (default) or the origin, for /admin routes. */
  base?: "api" | "origin";
  locales?: string[];
  helpers?: Helper[];
  /** users-permissions settings the suite was recorded under. */
  usersPermissions?: { jwtManagement?: "refresh"; registerAllowedFields?: string[] };
  /** Turned on for the authenticated role before the suite, as camis's IR grants them. */
  userGrants?: boolean;
  /** Actions turned on for the public role before the suite. */
  publicGrants?: string[];
  /** The populate runner's token: a custom API token with these actions instead of full access. */
  tokenActions?: string[];
  /** A strapi-php export imported (`strapi import --force`) before the suite runs. */
  archive?: string;
  /** SQL run on the oracle's database after the import (strapi-php's token tables). */
  sql?: string;
  /** Seed vectors that only describe how an archive was made; listed so coverage counts them. */
  seed?: string;
};

const populate = (name: string, extra: Partial<Suite> = {}): Suite => ({
  name,
  runner: "populate",
  vectors: `${name}-vectors.json`,
  ...extra,
});
const auth = (name: string, extra: Partial<Suite> = {}): Suite => ({
  name,
  runner: "auth",
  vectors: `${name}-vectors.json`,
  ...extra,
});
const transferRead = (name: string, archive: string): Suite => ({
  name: `transfer-${name}`,
  runner: "populate",
  vectors: `transfer/${name === "read" ? "" : `${name}-`}read-vectors.json`,
  seed: `transfer/${name === "read" ? "" : `${name}-`}seed-vectors.json`,
  archive: `transfer/${archive}`,
});

// In the order of adapter-filament-boot.yml's strapi-api job.
export const SUITES: Suite[] = [
  { name: "rest-query", runner: "rest", vectors: "rest-query-vectors.json" },
  populate("populate"),
  // "the token of a caller whose role may read users", and a public role that reads and writes
  // reviews but may not read users.
  populate("user-relation", {
    tokenActions: [
      ...["find", "findOne", "create", "update", "delete"].map((a) => `api::review.review.${a}`),
      "plugin::users-permissions.user.find",
      "plugin::users-permissions.user.findOne",
    ],
    publicGrants: [
      "api::review.review.find",
      "api::review.review.findOne",
      "api::review.review.create",
    ],
  }),
  populate("private-field"),
  populate("link-order"),
  populate("draft-publish"),
  populate("i18n", { locales: ["fr"] }),
  populate("single-type", { locales: ["fr"] }),
  populate("media"),
  populate("dynamic-zone"),
  populate("component"),
  populate("validation"),
  populate("constraint"),
  populate("graphql", { locales: ["fr"] }),
  populate("graphql-component"),
  populate("graphql-single-type", { locales: ["fr"] }),
  populate("publication-filter", { locales: ["fr"] }),
  transferRead("read", "strapi-php-export.tar.gz"),
  transferRead("link-order", "link-order-export.tar.gz"),
  transferRead("component-media", "component-media-export.tar.gz"),
  transferRead("nested-components", "nested-components-export.tar.gz"),
  auth("graphql-plugin", { locales: ["fr"], userGrants: true }),
  auth("auth", { userGrants: true }),
  auth("oauth", { helpers: ["oauth-provider"] }),
  auth("token"),
  auth("transfer-token", { base: "origin" }),
  auth("token-import", {
    vectors: "transfer/token-import-vectors.json",
    base: "origin",
    archive: "transfer/strapi-php-export.tar.gz",
    sql: "transfer/strapi-php-tokens.sql",
  }),
  auth("webhook", { helpers: ["webhook-receiver"] }),
  auth("user-query", { usersPermissions: { registerAllowedFields: ["blocked", "nickname"] } }),
  auth("session", { usersPermissions: { jwtManagement: "refresh" } }),
  { name: "mcp", runner: "mcp", vectors: "mcp/mcp-vectors.json" },
];

/** Vector files that are not replayed against strapi-php, and why. */
export const NOT_REPLAYED: Record<string, string> = {};

export const expectedFile = (suite: Suite): string =>
  suite.expected ?? suite.vectors.replace(/\.json$/, ".expected.json");
