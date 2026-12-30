<!-- @camis:generated — do not edit -->
# Deploying this camis-generated Strapi project

## Accounts and their sessions

A change of an account's password or address ends every session it has, whoever makes it: the
account's owner, a reset, an administrator in the Content Manager or the API, the project's own
code. No sign-in or token refresh that began before the change outlives it, whatever isolation
level the database defaults to, and the request that made the change answers with a new session. A
request whose session has ended meanwhile neither edits nor deletes its own account: it answers
401. Two changes of one account at the same moment, or a sign-in beside one, may be answered 400
"The account was changed at the same time: try again". `src/accounts/sessions.ts` does this,
registered by the users-permissions extension, and by `src/api/camis-safeguards` where a protected
copy of the project's replaces that.

Code of the project's (a hook, a controller) ends an account's sessions with:

```ts
import { endSessions } from "../accounts/sessions";
await endSessions(strapi, user.id);
```

- With the default tokens each account whose credentials have changed has a random stamp in the
  table `camis_account_stamps`, which its tokens carry. An account that has none takes tokens
  without one, so upgrading signs nobody out, and an emptied table refuses every token carrying one:
  do not empty it, and restore it with the users.
- A password changed before the project had these files ended nothing, and still has not: a token
  issued before that change is accepted until it expires or the account's next change. Where one
  may have leaked, call `endSessions` for the account once after upgrading.
- With `CAMIS_JWT_MANAGEMENT=refresh` an access token is refused as soon as its session has ended,
  rather than when it expires. The owner lists its sessions with `GET /api/auth/sessions` and ends
  one with `DELETE /api/auth/sessions/:id`; Strapi gives the authenticated role both (`getSessions`,
  `revokeSession`) in a new database only, so in one an earlier Strapi made an administrator does.
  `POST /api/auth/logout` ends the session it is sent with, or every one with the body
  `{"scope": "all"}`. It ends the sign-in of the refresh token in its cookie or body as well, as of
  another tab's: the cookie is cleared, and would leave a session nobody can end. Where that is
  another account's, the token must still be good; one refreshed at that moment is spent, and ends
  the caller's session alone. With a `deviceId` in the body it ends the sessions of that device
  instead, the one it is sent with only if it is one of them, and none where the account has no such
  device; the answer is 200 all the same, so send one only to sign another device out. However a
  session is ended, its whole sign-in is: every token it was given, before and after each refresh,
  and that of a refresh sent at the same moment. The account's other sign-ins go on. A refresh token
  is good once: sent again after it gave another, it is refused.
- A hook on the built-in User awaits its database work: what it leaves for later still runs in the
  change's transaction, which is over by then, and fails.
- Code issuing a token itself (`strapi.plugin("users-permissions").service("jwt").issue({ id })`)
  must have read the account in the same request, with `strapi.db.query(...).findOne` or
  `strapi.documents(...)`; otherwise the token carries no stamp, Strapi logs a warning, and it is
  refused if the account's credentials ever changed.
- Where PostgreSQL's default isolation level is repeatable read, an update of a user by code of the
  project's own through the query engine may be refused with 40001 beside a sign-in to the account:
  nothing is written, and it may be sent again.
- A write that Strapi's query engine does not see (SQL, `strapi.db.connection`) ends nothing, nor
  does one of the project's own through the query engine while a data transfer to or from this
  server is open, when Strapi runs no lifecycles for the whole process; the auth endpoints and
  `PUT /api/users/:id` do not depend on them. While one is open, a sign-in to an account that has a
  stamp gets a token that is refused.

The session settings are the variables the Laravel app reads; unset, each is Strapi's default:

- `CAMIS_JWT_MANAGEMENT` (`jwtManagement`): `legacy-support`, one lasting token, or `refresh`.
- `CAMIS_JWT_LIFESPAN` (`jwt.expiresIn`): seconds a lasting token goes on; `0` for a century.
- `CAMIS_ACCESS_TOKEN_LIFESPAN`, `CAMIS_MAX_REFRESH_TOKEN_LIFESPAN` and
  `CAMIS_IDLE_REFRESH_TOKEN_LIFESPAN` (`sessions`), in seconds.
- `CAMIS_SESSIONS_HTTP_ONLY` (`sessions.httpOnly`): the refresh token in a cookie.
- `CAMIS_SESSIONS_COOKIE_NAME`, `CAMIS_SESSIONS_COOKIE_SECURE`,
  `CAMIS_SESSIONS_COOKIE_SAME_SITE`, `CAMIS_SESSIONS_COOKIE_PATH` and
  `CAMIS_SESSIONS_COOKIE_DOMAIN` (`sessions.cookie`).

The Laravel app's cookie is stricter where these are unset (Secure, SameSite=Strict, `/api/auth`);
Strapi's is `lax` on `/`, and Secure in production.

An account is given only an address that every mailer sends as it stands and every database
compares alike, at registration, through `/api/users`, in the Content Manager and by a sign-in
provider: printable ASCII, no quoted local part or address literal, and an international domain in
its `xn--` form. An account that already has another keeps it and signs in.
`src/accounts/addresses.ts` checks it there and in every write through the document service (the
admin's MCP server, the project's own `strapi.documents`). A project that writes an address with
`strapi.db.query` checks it itself, with that file's `storedAddress()`.

users-permissions limits what one caller address asks. A caller with many has as many turns at one
account, so these variables bound them per account, over an hour, whoever asks. Each is off unless
set, and a refusal answers 429 with `Retry-After`:

- `CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR`: sign-ins to one name (an account's address and its
  username are two), counted alike whether an account has it. Whoever knows a name can use its
  turns up, which keeps the account's owner from signing in with it meanwhile: set it well above
  what a person needs (30, say). Case, width, accents and spaces around a name make no other name
  of it; one a database still takes for the account's (MySQL ignores control characters) finds no
  account.
- `CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR`: changes of password and account deletions together, so a
  copied token cannot be used to guess the password.
- `CAMIS_ACCOUNT_MAIL_PER_HOUR`: mails of one kind (a reset, a confirmation) to one address. One
  over the bound is skipped, and answered as one sent.

`src/accounts/limits.ts` counts in the server's memory, so each instance has counts of its own,
and a restart begins them afresh. It keeps a digest of each name, of at most 100,000 names a limit;
past that those asked least go first, so pushing one account's count out takes about 100,000
requests for every turn it had taken.

## Accounts and webhooks

What an account's owner or a guest does to it (a registration, a forgotten, reset or changed
password, `PUT /api/users/:id`) is sent to no webhook that listens to `entry.create` or
`entry.update` of every type, as Strapi before 5.67 sent none. A webhook is sent these writes when
it names the type: choose the events for User alone in the admin's webhook settings, which keep them
as `contentTypeEvents`:

```json
{ "events": [], "contentTypeEvents": { "plugin::users-permissions.user": ["entry.create"] } }
```

Give accounts a webhook of their own: Strapi drops an event from `contentTypeEvents` where the same
webhook listens to it for every type. It is sent the account's address and username, never its
password, hash or codes, and of each related entry (its role, the rows it owns) the `id` and
`documentId` alone.

An administrator's edit in the Content Manager, and the project's own
`strapi.documents("plugin::users-permissions.user")`, are sent to every webhook on the event, with
the account's related entries whole, as before. `src/accounts/webhooks.ts` does this; the audit log
records every write whatever the webhooks are.

## Failed queries in the log

knex writes a failed query's values into its error, and PostgreSQL and MySQL quote the one they
refused: an address or a password's hash in Strapi's log. `src/database/failed-queries.ts`, which
the users-permissions extension registers, takes them out of the error itself, so no log, error
tracker or answer has them: what is left is the statement with its placeholders (or its first word,
where it may hold a value of its own; a number written into it shows as `?`) and the driver's code.
The error of a query read as a stream (knex's `.stream()`, which Strapi does not use) keeps what
the driver wrote: do not log one as it is. To see the values, repeat the query in
development with knex's `debug`.

## Filters inside a populate

Strapi refuses a filter or a sort through a relation to a type the caller may not `find` (400
`Invalid key`), but not one inside a populate, where `populate[writer][filters][role][type]=x` told
any caller who may read the writer which role that account has.
`src/content-api/populate-filters.ts`, which the users-permissions extension registers, refuses
those the same way, for every role and custom API token. A client that filters or sorts a populate
through a relation needs the `find` of the relation's type. On a content type's route open to anyone
(`auth: false`) no type is one the caller may `find`, so Strapi refuses every filter and sort
through a relation, and this every one inside a populate. A query validated without an `auth` (by a
users-permissions action on a route the project opens, such as `user.find`, or by the project's own
code calling `strapi.contentAPI.validate.query`) is held to that inside a populate alone: Strapi
checks its own filters and what it populates for no one, an account's role included, so open such an
action only where anyone may read all of that. The project's own code hands over the request's
`auth` (`ctx.state.auth`).

## API tokens

`config/admin.ts` reads `ENCRYPTION_KEY`, any secret string, with which Strapi encrypts an API token
so the admin panel can show it again. Set one of your own in production, and keep it: under another,
the tokens made before still work and are no longer shown. Without one Strapi warns, and shows a
token only once, when it is made.

A custom API token is held to its own scopes, and stands for no role or user. Where the project's
roles restrict anyone, the generated controllers answer it 403 on an action some role holds under a
condition and on a type from which a file or a polymorphic relation is reached, and leave out of
what it populates or filters the entries a role reads under a condition; the upload API answers it
403. Everywhere else it reads and writes as far as its scopes go. The gap report lists each, as
`apiCustomToken`. As Strapi has it, an update of one type can move entries of another through a
relation that shows on both, for a token that holds the update of the type written and the `find` of
the other: give a token both only where it may move those too. A full-access or read-only token is
held to no condition at all: give one only to a client that may read every entry.

## Admin roles

On every boot, `src/index.ts` seeds each role of the IR as an admin role (Strapi's admin keeps a
copy of every role) with its permissions and records, in Strapi's core store, the rows it seeded. A
row it recorded that the IR no longer grants (a grant deleted, or its condition or fields changed)
is revoked; any other row is left as it is, since an administrator may have added it.

A role camis made is one with no `code`. Strapi's role service always sets one, on its own roles
(Super Admin, Editor, Author) and on each an administrator makes, so an IR role named as one of
Strapi's maps onto it and is never adopted: the rows it holds that the IR does not grant (Strapi's
defaults, or an administrator's) are named once, and again only when they change. A role a seed
script or a plugin wrote straight to the database, without going through that service, has no
code either, and counts as camis's.

On a type that keeps locales, Strapi's admin gives a role nothing in a locale its permission does
not name, so each permission there is seeded naming every field and every locale there is (a rule on
one field: that field, in every locale). A locale added while the project runs is the roles' after
its next boot.

Strapi's Content Manager answers a write of an entry, and any read of a single type, with its other
locales whole, whatever fields the role may read. In this project every answer of the admin's about
an entry tells of its other locales by their ids, locale, status and dates alone, as its list does
(`src/safeguards/localizations.ts`).

### Upgrading

A camis before this one named neither fields nor locales on such a type: a role could create an
entry there and then not see it. The first boot replaces those rows, and the role's administrators
read and edit the entries of a type that keeps locales, in every locale, as the IR grants them. If
one should not, take the grant out of the IR before that boot.

A project an earlier camis built (before it recorded what it seeded) has rows of the roles camis
made that no boot recorded: some may be seeds the IR has since narrowed, still granting what it took
away. On each boot the bootstrap logs a warning for each role that holds permissions the IR does not
grant and camis did not record seeding, naming each row. Review the boot's warning before anything
else, in the admin's Roles settings, then either delete the rows you do not want or boot once with
`CAMIS_ADOPT_ADMIN_PERMISSIONS=true`: the variable is read once at boot, and for that boot every
row of a role camis made is claimed as its own and reconciled with the IR, so each the IR does not
grant is revoked. Unset it afterwards: an administrator's own rows on a role camis made are revoked
too, as are those of a role a seed script or a plugin wrote with no code.

## A relation's onDelete

`src/on-delete/rules.json` lists, by the type deleted, each relation that restricts or cascades
its delete. The users-permissions extension (`src/extensions/users-permissions/strapi-server.ts`)
registers `src/on-delete/guard.ts` as a document service middleware, which every delete through
Strapi's document service passes: the content API, the Content Manager's single and bulk deletes,
account deletion and any code of the project's that calls `strapi.documents(uid).delete()`. It
also applies the rules into the user when its user service removes an account
(`DELETE /api/users/me`, `DELETE /api/users/:id`). Where a type the rules name keeps locales, the
i18n extension (`src/extensions/i18n/strapi-server.ts`) applies them to an administrator's delete
of a locale (Settings > Internationalization), which deletes every entry in it past the document
service: refused with 409 while a `restrict` links to an entry in it, and cascading where it is a
document's last locale, all in one transaction. An entry another request adds to the locale while
the rules are applied refuses the delete with 409 ("This entry changed while it was being deleted:
send the delete again."), nothing deleted, as i18n would delete it without them: the extension
counts what i18n's delete of each such type removes against the entries the rules were applied to,
through Strapi's database lifecycles, so code that disables them turns the check off. Strapi's own
data transfer does, for the whole process, while a remote transfer's websocket is open
(`/admin/transfer/runner/push` or `/admin/transfer/runner/pull`: a pull from this server as well as
a push to it). The project enables transfer tokens (`TRANSFER_TOKEN_SALT`), so whoever holds one
can make a locale's delete run without the check during a transfer; the content API and the
Content Manager cannot. Do not delete a locale while a transfer runs, and issue no transfer token
that is not needed. A protected copy of either extension need not keep
what it does: camis then registers it in `src/api/camis-safeguards/index.ts`.

Each relation applies in the order the IR declares it, as on the Filament target:

- `restrict` refuses the delete with 409 (`HttpError`, "This entry cannot be deleted while other
  entries link to it.") while any entry links to what it removes, and deletes nothing.
- `cascade` deletes each document that links to it first, every version and locale, through the
  document service, so its own rules apply, whatever the caller may do to it. All of it runs in
  the delete's transaction.
- A delete of one locale while another remains cascades nothing (Strapi unlinks what linked to
  it); unpublishing and discarding a draft remove a version, not the entry, and apply nothing. A
  delete whose filters leave part of an entry it cascaded from is refused with 400, as is one
  naming no `documentId`.
- On PostgreSQL and MySQL the delete locks the entries it removes first (`SELECT ... FOR UPDATE`):
  another request linking an entry to them waits, then fails its foreign key check; one that
  linked before is waited for and counted. On PostgreSQL the delete's own transaction runs at read
  committed, whatever the server's default, so what it reads after a lock it waited for is what
  was committed meanwhile. An entry the document gains while the delete waits (a publish's new
  version, another locale) starts the delete again; one it gains after is refused with 409 rather
  than left behind. Two deletes cascading into each other can deadlock: the one the
  database gives up starts again, or answers 409 ("This entry changed while it was being deleted:
  send the delete again.") once Strapi has begun removing its entries or inside a transaction the
  caller opened; send it again. On MySQL a link waiting longer than `innodb_lock_wait_timeout`
  fails with a lock wait timeout instead.

A delete that bypasses them, a query engine call such as `strapi.db.query(uid).delete()`, a
plugin doing so, a data transfer import (`strapi import`, `strapi transfer`) or SQL, only unlinks
the entries that link to the deleted one: delete or relink them first. So does Strapi itself on
the first boot after a type stops keeping locales, when it deletes the type's entries in every
locale but the default (its i18n migration), and on the first boot after a type stops keeping
drafts, when it deletes the type's drafts through the query builder, an entry never published
whole (its draft and publish migration, `disableDraftAndPublish`): delete or relink what links to
those entries first.
