import { readFileSync } from "node:fs";
import {
  stableJson,
  withMarker,
  type EmailChangeSettings,
  type GeneratedFile,
} from "@camis/adapter-kernel";

export const ACCOUNT_SESSIONS_PATH = "src/accounts/sessions.ts";
export const ACCOUNT_ADDRESSES_PATH = "src/accounts/addresses.ts";
export const ACCOUNT_LIMITS_PATH = "src/accounts/limits.ts";
export const ACCOUNT_WEBHOOKS_PATH = "src/accounts/webhooks.ts";

const runtimeSource = (source: string): string =>
  readFileSync(new URL(`./runtime/${source}`, import.meta.url), "utf8");

const runtimeFile = (path: string, source: string): GeneratedFile => ({
  path,
  content: withMarker(runtimeSource(source)),
});

/** What closes a runtime that a change of address builds on: the names it exports for that alone. */
const SHARED_WITH_EMAIL_CHANGE = "\n/** What a change of address ";

/** The runtime without them, for a project that has no such flow. */
const unshared = (path: string, source: string): GeneratedFile => {
  const parts = runtimeSource(source).split(SHARED_WITH_EMAIL_CHANGE);
  if (parts.length !== 2)
    throw new Error(`${source} names what it shares ${parts.length - 1} times`);
  return { path, content: withMarker(parts[0]!) };
};

/**
 * The runtimes that end an account's sessions with a change of its credentials, check the address
 * it is given, limit what is asked of it (#159) and which webhooks its writes are sent to (#165).
 * Every project has them: users-permissions, which gives every project its accounts, does none of
 * it.
 */
export const accountFiles = (
  /** The project's change of address, whose runtime goes beside them. */
  emailChange?: EmailChangeSettings,
): GeneratedFile[] => {
  const shared = emailChange === undefined ? unshared : runtimeFile;
  return [
    shared(ACCOUNT_SESSIONS_PATH, "accounts.ts"),
    runtimeFile(ACCOUNT_ADDRESSES_PATH, "addresses.ts"),
    shared(ACCOUNT_LIMITS_PATH, "limits.ts"),
    runtimeFile(ACCOUNT_WEBHOOKS_PATH, "account-webhooks.ts"),
    ...(emailChange === undefined ? [] : emailChangeFiles(emailChange)),
  ];
};

const RUNTIME_IMPORT = 'from "./accounts"';

const emailChangeFiles = (settings: EmailChangeSettings): GeneratedFile[] => {
  const source = runtimeSource("email-change.ts");
  if (source.split(RUNTIME_IMPORT).length !== 2)
    throw new Error(`email-change.ts does not name ${RUNTIME_IMPORT} once`);
  return [
    {
      path: "src/accounts/email-change.ts",
      content: withMarker(source.replace(RUNTIME_IMPORT, 'from "./sessions"')),
    },
    { path: "src/accounts/email-change.json", content: stableJson(settings) },
  ];
};

/** The action of the runtime that answers each endpoint of a change of address. */
const EMAIL_CHANGE_ACTIONS: Record<string, string> = {
  RequestEmailChange: "request",
  ResendEmailChange: "resend",
  ConfirmEmailChange: "confirm",
};

/** The controller of an endpoint of a change of address: camis's own, so generated and not seeded. */
export const emailChangeController = (endpoint: string): string => {
  const action = EMAIL_CHANGE_ACTIONS[endpoint];
  if (action === undefined) throw new Error(`${endpoint} is no endpoint of a change of address`);
  return withMarker(`import { emailChanges, type EmailChangeContext } from "../../../accounts/email-change";
import settings from "../../../accounts/email-change.json";

export default ({ strapi }: { strapi: any }) => ({
  handle: (ctx: EmailChangeContext) => emailChanges(strapi, settings).${action}(ctx),
});
`);
};

/** DEPLOY.md's section on changes of address. */
export const emailChangeDeploy = ({
  minutes,
}: EmailChangeSettings): string => `## Changes of address

An account changes its address by a link mailed to the new one: \`POST /api/account/email-change\`
with \`{ "email", "password" }\` asks for it, \`/resend\` mails another link, and the page the link
opens posts its \`code\` to \`/confirm\` as \`{ "token" }\`, by a button of the reader's rather than as it
loads. \`GET /api/email-changes\` and \`DELETE\` look a waiting change up and cancel it. The change ends
every session of the account.

- \`CAMIS_EMAIL_CHANGE_URL\`: the page of the site a link opens, to which \`?code=\` and the code are
  added. An https address (http on this machine alone), with no query, fragment or credentials.
  Without it asking answers 503.
- \`CAMIS_EMAIL_CHANGE_PER_HOUR\` (5 unless set): the asks and resends of one account an hour, a wrong
  password among them. Counted in the server's memory, as the limits below are.
- \`CAMIS_ACCOUNT_MAIL_PER_HOUR\` bounds the mails to one new address too, whoever asks. One over it is
  skipped and answered as sent, and a link that address has been sent stays good.

The mails go through the email plugin: a server without a provider that sends answers 503, and so
does one whose provider fails. A link is good for ${minutes} minutes, once, until the account asks again or its
password or address changes. An address another account has is answered as any other, and mailed a
notice. An account made by a sign-in provider has no password, so it cannot ask. The old address is
told where it can be: one whose mailbox refuses the notice keeps no account to itself, so the change
goes on and the log says so.

The server alone writes a waiting change: the Content Manager shows and deletes one, and answers
403 to anything else, whatever the role. The type lists people's addresses, so the stock Editor and
Author are given no permission on it, as they are given none on the users; give a role its own where
it needs one. Without \`accounts.emailChange\` again, Strapi drops the table as it starts.

Changes that expired are deleted by the next ask, and each day at 03:41 (the server's time), since
each holds an address nobody proved. The daily sweep is the task \`camisEmailChangeSweep\` of Strapi's
cron, as Strapi's own daily tasks are: each server runs it, whatever \`cron\` in \`config/server.ts\`
says, and the tasks named there run as before. One that fails is logged, and stops no other task.

An account written at the same moment by two requests may answer one of them 400 \`try again\`. Code
of your own that deletes users by \`strapi.db.query\`, on PostgreSQL at \`repeatable read\`, gets the
database's own error (40001) instead, to retry as any there.

Strapi has no unique index on the address of its users: an account registering with an address at
the very moment another confirms it leaves two with it, as two registering at once do. A project that
must rule that out adds the index to \`up_users\` (\`email\`) in a migration of its own.
`;

export const FAILED_QUERIES_PATH = "src/database/failed-queries.ts";

/** The runtime that keeps a failed query's values out of its error, in every project too. */
export const failedQueriesFile = (): GeneratedFile =>
  runtimeFile(FAILED_QUERIES_PATH, "failed-queries.ts");

/** DEPLOY.md's section on what a failed query leaves in the log. */
export const FAILED_QUERIES_DEPLOY = `## Failed queries in the log

knex writes a failed query's values into its error, and PostgreSQL and MySQL quote the one they
refused: an address or a password's hash in Strapi's log. \`src/database/failed-queries.ts\`, which
the users-permissions extension registers, takes them out of the error itself, so no log, error
tracker or answer has them: what is left is the statement with its placeholders (or its first word,
where it may hold a value of its own; a number written into it shows as \`?\`) and the driver's code.
The error of a query read as a stream (knex's \`.stream()\`, which Strapi does not use) keeps what
the driver wrote: do not log one as it is. To see the values, repeat the query in
development with knex's \`debug\`.
`;

export const POPULATE_FILTERS_PATH = "src/content-api/populate-filters.ts";

/** The runtime that holds a populate's filters to what the caller may find, in every project. */
export const populateFiltersFile = (): GeneratedFile =>
  runtimeFile(POPULATE_FILTERS_PATH, "populate-filters.ts");

/** DEPLOY.md's section on filters inside a populate. */
export const POPULATE_FILTERS_DEPLOY = `## Filters inside a populate

Strapi refuses a filter or a sort through a relation to a type the caller may not \`find\` (400
\`Invalid key\`), but not one inside a populate, where \`populate[writer][filters][role][type]=x\` told
any caller who may read the writer which role that account has.
\`src/content-api/populate-filters.ts\`, which the users-permissions extension registers, refuses
those the same way, for every role and custom API token. A client that filters or sorts a populate
through a relation needs the \`find\` of the relation's type. On a content type's route open to anyone
(\`auth: false\`) no type is one the caller may \`find\`, so Strapi refuses every filter and sort
through a relation, and this every one inside a populate. A query validated without an \`auth\` (by a
users-permissions action on a route the project opens, such as \`user.find\`, or by the project's own
code calling \`strapi.contentAPI.validate.query\`) is held to that inside a populate alone: Strapi
checks its own filters and what it populates for no one, an account's role included, so open such an
action only where anyone may read all of that. The project's own code hands over the request's
\`auth\` (\`ctx.state.auth\`).
`;

/** The runtime that keeps an owner from being written from the user's side, where there is one. */
export const ownerInversesFiles = (ownerInverses: readonly string[]): GeneratedFile[] =>
  ownerInverses.length === 0
    ? []
    : [runtimeFile("src/accounts/owner-inverses.ts", "owner-inverses.ts")];

/** DEPLOY.md's section on accounts. */
export const ACCOUNTS_DEPLOY = `## Accounts and their sessions

A change of an account's password or address ends every session it has, whoever makes it: the
account's owner, a reset, an administrator in the Content Manager or the API, the project's own
code. No sign-in or token refresh that began before the change outlives it, whatever isolation
level the database defaults to, and the request that made the change answers with a new session. A
request whose session has ended meanwhile neither edits nor deletes its own account: it answers
401. Two changes of one account at the same moment, or a sign-in beside one, may be answered 400
"The account was changed at the same time: try again". \`src/accounts/sessions.ts\` does this,
registered by the users-permissions extension, and by \`src/api/camis-safeguards\` where a protected
copy of the project's replaces that.

Code of the project's (a hook, a controller) ends an account's sessions with:

\`\`\`ts
import { endSessions } from "../accounts/sessions";
await endSessions(strapi, user.id);
\`\`\`

- With the default tokens each account whose credentials have changed has a random stamp in the
  table \`camis_account_stamps\`, which its tokens carry. An account that has none takes tokens
  without one, so upgrading signs nobody out, and an emptied table refuses every token carrying one:
  do not empty it, and restore it with the users.
- A password changed before the project had these files ended nothing, and still has not: a token
  issued before that change is accepted until it expires or the account's next change. Where one
  may have leaked, call \`endSessions\` for the account once after upgrading.
- With \`CAMIS_JWT_MANAGEMENT=refresh\` an access token is refused as soon as its session has ended,
  rather than when it expires. The owner lists its sessions with \`GET /api/auth/sessions\` and ends
  one with \`DELETE /api/auth/sessions/:id\`; Strapi gives the authenticated role both (\`getSessions\`,
  \`revokeSession\`) in a new database only, so in one an earlier Strapi made an administrator does.
  \`POST /api/auth/logout\` ends the session it is sent with, or every one with the body
  \`{"scope": "all"}\`. It ends the sign-in of the refresh token in its cookie or body as well, as of
  another tab's: the cookie is cleared, and would leave a session nobody can end. Where that is
  another account's, the token must still be good; one refreshed at that moment is spent, and ends
  the caller's session alone. With a \`deviceId\` in the body it ends the sessions of that device
  instead, the one it is sent with only if it is one of them, and none where the account has no such
  device; the answer is 200 all the same, so send one only to sign another device out. However a
  session is ended, its whole sign-in is: every token it was given, before and after each refresh,
  and that of a refresh sent at the same moment. The account's other sign-ins go on. A refresh token
  is good once: sent again after it gave another, it is refused.
- A hook on the built-in User awaits its database work: what it leaves for later still runs in the
  change's transaction, which is over by then, and fails.
- Code issuing a token itself (\`strapi.plugin("users-permissions").service("jwt").issue({ id })\`)
  must have read the account in the same request, with \`strapi.db.query(...).findOne\` or
  \`strapi.documents(...)\`; otherwise the token carries no stamp, Strapi logs a warning, and it is
  refused if the account's credentials ever changed.
- Where PostgreSQL's default isolation level is repeatable read, an update of a user by code of the
  project's own through the query engine may be refused with 40001 beside a sign-in to the account:
  nothing is written, and it may be sent again.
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

An account is given only an address that every mailer sends as it stands and every database
compares alike, at registration, through \`/api/users\`, in the Content Manager and by a sign-in
provider: printable ASCII, no quoted local part or address literal, and an international domain in
its \`xn--\` form. An account that already has another keeps it and signs in.
\`src/accounts/addresses.ts\` checks it there and in every write through the document service (the
admin's MCP server, the project's own \`strapi.documents\`). A project that writes an address with
\`strapi.db.query\` checks it itself, with that file's \`storedAddress()\`.

users-permissions limits what one caller address asks. A caller with many has as many turns at one
account, so these variables bound them per account, over an hour, whoever asks. Each is off unless
set, and a refusal answers 429 with \`Retry-After\`:

- \`CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR\`: sign-ins to one name (an account's address and its
  username are two), counted alike whether an account has it. Whoever knows a name can use its
  turns up, which keeps the account's owner from signing in with it meanwhile: set it well above
  what a person needs (30, say). Case, width, accents and spaces around a name make no other name
  of it; one a database still takes for the account's (MySQL ignores control characters) finds no
  account.
- \`CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR\`: changes of password and account deletions together, so a
  copied token cannot be used to guess the password.
- \`CAMIS_ACCOUNT_MAIL_PER_HOUR\`: mails of one kind (a reset, a confirmation) to one address. One
  over the bound is skipped, and answered as one sent.

\`src/accounts/limits.ts\` counts in the server's memory, so each instance has counts of its own,
and a restart begins them afresh. It keeps a digest of each name, of at most 100,000 names a limit;
past that those asked least go first, so pushing one account's count out takes about 100,000
requests for every turn it had taken.

## Accounts and webhooks

What an account's owner or a guest does to it (a registration, a forgotten, reset or changed
password, \`PUT /api/users/:id\`) is sent to no webhook that listens to \`entry.create\` or
\`entry.update\` of every type, as Strapi before 5.67 sent none. A webhook is sent these writes when
it names the type: choose the events for User alone in the admin's webhook settings, which keep them
as \`contentTypeEvents\`:

\`\`\`json
{ "events": [], "contentTypeEvents": { "plugin::users-permissions.user": ["entry.create"] } }
\`\`\`

Give accounts a webhook of their own: Strapi drops an event from \`contentTypeEvents\` where the same
webhook listens to it for every type. It is sent the account's address and username, never its
password, hash or codes, and of each related entry (its role, the rows it owns) the \`id\` and
\`documentId\` alone.

An administrator's edit in the Content Manager, and the project's own
\`strapi.documents("plugin::users-permissions.user")\`, are sent to every webhook on the event, with
the account's related entries whole, as before. \`src/accounts/webhooks.ts\` does this; the audit log
records every write whatever the webhooks are.
`;
