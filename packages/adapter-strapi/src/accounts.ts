import { readFileSync } from "node:fs";
import { withMarker, type GeneratedFile } from "@camis/adapter-kernel";

export const ACCOUNT_SESSIONS_PATH = "src/accounts/sessions.ts";

/**
 * The runtime that ends an account's sessions with a change of its credentials (#159). Every
 * project has it: users-permissions, which gives every project its accounts, does not.
 */
export const accountFiles = (): GeneratedFile[] => [
  {
    path: ACCOUNT_SESSIONS_PATH,
    content: withMarker(readFileSync(new URL("./runtime/accounts.ts", import.meta.url), "utf8")),
  },
];

export const FAILED_QUERIES_PATH = "src/database/failed-queries.ts";

/** The runtime that keeps a failed query's values out of its error, in every project too. */
export const failedQueriesFile = (): GeneratedFile => ({
  path: FAILED_QUERIES_PATH,
  content: withMarker(
    readFileSync(new URL("./runtime/failed-queries.ts", import.meta.url), "utf8"),
  ),
});

/** DEPLOY.md's section on what a failed query leaves in the log. */
export const FAILED_QUERIES_DEPLOY = `## Failed queries in the log

knex writes a failed query's values into its error, and PostgreSQL and MySQL quote the one they
refused: an address or a password's hash in Strapi's log. \`src/database/failed-queries.ts\`, which
the users-permissions extension registers, takes them out of the error itself, so no log, error
tracker or answer has them: what is left is the statement with its placeholders (or its first word,
where it may hold a value of its own) and the driver's code. To see the values, repeat the query in
development with knex's \`debug\`.
`;

/** DEPLOY.md's section on accounts. */
export const ACCOUNTS_DEPLOY = `## Accounts and their sessions

A change of an account's password or address ends every session it has, whoever makes it: the
account's owner, a reset, an administrator in the Content Manager or the API, the project's own
code. No sign-in or token refresh that began before the change outlives it, and the request that
made the change answers with a new session. \`src/accounts/sessions.ts\`, which the users-permissions
extension registers, does this; a protected copy of the extension must keep its
\`guardAccounts(plugin)\`.

Code of the project's (a hook, a controller) ends an account's sessions with:

\`\`\`ts
import { endSessions } from "../accounts/sessions";
await endSessions(strapi, user.id);
\`\`\`

- With the default tokens each account whose credentials have changed has a random stamp in the
  table \`camis_account_stamps\`, which its tokens carry. An account that has none takes tokens
  without one, so upgrading signs nobody out, and an emptied table refuses every token carrying one:
  do not empty it, and restore it with the users.
- With \`CAMIS_JWT_MANAGEMENT=refresh\` an access token is refused as soon as its session has ended,
  rather than when it expires.
- Code issuing a token itself (\`strapi.plugin("users-permissions").service("jwt").issue({ id })\`)
  must have read the account in the same request, with \`strapi.db.query(...).findOne\` or
  \`strapi.documents(...)\`; otherwise the token carries no stamp, Strapi logs a warning, and it is
  refused if the account's credentials ever changed.
- A write that Strapi's query engine does not see (SQL, \`strapi.db.connection\`) ends nothing, nor
  does one of the project's own through the query engine while a data transfer to or from this
  server is open, when Strapi runs no lifecycles for the whole process; the auth endpoints and
  \`PUT /api/users/:id\` do not depend on them. While one is open, a sign-in to an account that has a
  stamp gets a token that is refused.

The session settings are the variables the Laravel app reads; unset, each is Strapi's default:

- \`CAMIS_JWT_MANAGEMENT\` (\`jwtManagement\`): \`legacy-support\`, one lasting token, or \`refresh\`.
- \`CAMIS_JWT_LIFESPAN\` (\`jwt.expiresIn\`): seconds a lasting token goes on; \`0\` for a century.
- \`CAMIS_ACCESS_TOKEN_LIFESPAN\`, \`CAMIS_MAX_REFRESH_TOKEN_LIFESPAN\` and
  \`CAMIS_IDLE_REFRESH_TOKEN_LIFESPAN\` (\`sessions\`), in seconds.
- \`CAMIS_SESSIONS_HTTP_ONLY\` (\`sessions.httpOnly\`): the refresh token in a cookie.
- \`CAMIS_SESSIONS_COOKIE_NAME\`, \`CAMIS_SESSIONS_COOKIE_SECURE\`,
  \`CAMIS_SESSIONS_COOKIE_SAME_SITE\`, \`CAMIS_SESSIONS_COOKIE_PATH\` and
  \`CAMIS_SESSIONS_COOKIE_DOMAIN\` (\`sessions.cookie\`).

The Laravel app's cookie is stricter where these are unset (Secure, SameSite=Strict, \`/api/auth\`);
Strapi's is \`lax\` on \`/\`, and Secure in production.
`;
