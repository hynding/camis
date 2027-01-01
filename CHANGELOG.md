# Changelog

Every camis package shares this version, at major 0 ([docs/RELEASING.md](docs/RELEASING.md)).
strapi-plugin-camis has [its own changelog](integrations/strapi-plugin-camis/CHANGELOG.md).

## [Unreleased]

### Fixed

- A Ring 1 condition in PHP reads a variable holding an enumeration case (a model's cast) as its
  value; comparing one threw (Phase 145).

- An admin list may read a relation that another type declares the inverse of (`listPath` refused
  it, though the model has it) (Phase 143).

- On the Strapi API style a path with no route is a 404 in Strapi's error body for every method;
  only GET was, and any other method got Laravel's 405 (Phase 137).

- On the Laravel app's Strapi API style, a register key that `CAMIS_REGISTER_ALLOWED_FIELDS` allows
  is stored on the new account where `users` has its column (the app's `name` among them), as
  Strapi stores it; it was taken and dropped (Phase 135).

### Added

- Fleets: `fleet.json` lists a project's deployed instances in priority order, each in a database
  group; every runtime answers a health report at `/api/_fleet/health` once `FLEET_INSTANCE` and
  `FLEET_GROUP` are set; `camis fleet status` and `camis fleet doctor` read it; `camis fleet router`
  writes a Cloudflare Worker that sends each request to the first healthy instance, moves reads on
  when one is slow or out, and sends a write once to the write group
  ([docs/FLEET.md](docs/FLEET.md), Phases 146 and 147).

- The users-permissions Users list takes the builtin user's admin `list`, `actions` and `detail`,
  whose paths may name the app's own columns on `users` (fields the users do not hold, still kept
  out of their schema and API) (Filament target, Strapi API style, Phase 144).

- The Strapi API style's Content Manager offers a type's admin actions (rows and bulk), its detail
  view (with its widgets and related lists) and its `query` and `trashed` filters, and applies its
  list's `scope` and `hidden`; the list's columns, order, page size and `readOnly` are reported as
  the view configuration's (Filament target, Phase 143).

- Admin action inputs picked from a seeded hook's choices (`choices`, a searchable select), and a
  limit on how often one user runs an action (`limit: {max, perMinutes}`, counted on the server)
  (Filament target, Phase 142).

- Admin widgets about one entry (`record: true`), shown on its detail view (`detail.widgets`) and
  given that entry, and chart widgets (`kind: "chart"`, `chart: line|bar`, optional `filters`) fed
  by a seeded hook (Filament target, Phase 141).

- `CAMIS_LINK_BY_EMAIL` (Filament target, Strapi API style): providers named there (comma
  separated) sign in the password account of the address they vouch for, and confirm it, instead of
  Strapi's `Email is already taken.`. Off by default (Phase 140).

- A sign-up screen's `CamisSignUpRefused` takes `field:`, so its 400 points at that sign-up field
  the way a validation error does (`details.errors[0].path`), and `forbidden: true`, a 403
  `ForbiddenError` for a refusal no field could fix, such as sign-ups being closed (Phase 139).

- On the Laravel app's Strapi API style, a sign-up (register, or a provider's first sign-in) fires
  Laravel's `Registered` event, so the app's own listeners run, its verification mail among them
  (Phase 138).

- A relation's `includeDeleted` (a manyToOne or oneToOne to a type with `softDelete`) still reads
  the linked entry once it is deleted: the Filament target's relation adds `withTrashed()`
  (Phase 136).

- A content type's `softDelete` works on the Filament target with Laravel storage: its table gets
  `deleted_at` and its model `SoftDeletes`, so a delete keeps the row and every read leaves it out.
  On Strapi's own storage it is a downgrade, beside draft and publish or localization an error, and
  on the Express target a downgrade; until now both targets dropped it silently. A relation's
  `cascade` or `restrict` into such a type acts when the entry is deleted for good, not on the soft
  delete, which keeps the row (Phase 134).

- A Filament target's `embed` (`panel`, `middleware`, `roleAttribute`) writes only an admin panel
  into a Laravel app that already exists, over its own models and tables: resources, policies,
  `Ring1`, a panel provider on the app's `web` group and middleware, and
  `app/Filament/CamisPanel/{PanelRole,PanelAccess}.php`. Policies read the role from the user's own
  attribute instead of Spatie. `camis build` refuses to write over a file the app holds that no
  earlier build wrote, and prints the wiring left to do. Components, dynamic zones, json, blocks,
  custom editors, `onDelete` and keyless-side relations are error gaps there (Phase 125).
- A field's `help` (a sentence, or `{ hint }`, a seeded Ring 2 class wording it when the form
  opens) shows under it in the Filament admin. An enumeration's `source` (`enum`, `allowedBy`) names
  the host app's own enumeration: an embedded panel offers its cases by their labels, limited by the
  `allowedBy` static method, lists the value by its label, and its policies compare the value of an
  enumeration-cast column, not the case (Phase 126).
- A content type's `actions`: a button on the Filament list's rows (and selected rows with `bulk`)
  with a `confirm` text or a `confirmWith` field the user types, `input` fields, a `color`, the
  grant it `requires` (default `update`) and an `allowWhen` condition (Ring 1 over `record.*`,
  `record.id` and `user.*`). It runs a seeded handler (`app/Filament/CamisPanel/Actions/`) through
  `PanelActions`, which asks the type's policy method `<name>Action` again first, so a hidden action
  is refused on the server too. Strapi and Express report each action, help text and host
  enumeration as a downgrade (Phase 127).
- A content type's `list` shapes its Filament list: `columns` (a field, one relation's
  `relation.field`, or a relation's `count`; `label`, `searchable`, `sortable`, `format`), `sort`,
  a `scope` (Ring 1 equalities joined by and/or, written as the resource's query, so the admin
  neither lists nor opens other rows), `filters` (an enumeration's or boolean's values, `trashed`,
  or a seeded `query` hook, a switch or a choice of `options`), `perPage`, and `readOnly` (no
  create or edit page). In an app of camis's own a relation the IR does not declare is an error gap
  (Phase 128).
- A content type's `detail` opens an entry on a read-only Filament view (its `fields`, then a
  relation manager per `relations` entry listing the related type's rows with that type's own
  actions; the type's actions in the header). The document's `pages` (a seeded data hook and Blade
  view, `poll`, header `widgets`, record-less `actions` with seeded handlers) and `widgets` (`stats`
  or `table`, fed by seeded hooks, on the dashboard with `dashboard`). `list.hidden` keeps a type out
  of the menu. An embedded panel's pages and widgets open only to its admin roles, and its
  middleware is persistent, so Livewire's requests from an open page pass the host's checks too
  (Phase 129).
- An embedded panel carries a Pest kit: `tests/Feature/CamisPanel/PanelAccessTest.php` (a guest is
  sent to sign in, every list and page opens to the admin roles and is refused to every other role
  and to the admins the app turns away), `PanelActionsTest.php` (each action refused on the server
  to each role without the grant it needs) and `PanelSchemaTest.php` (the app's tables hold every
  column, and its models every relation, the panel reads), over helpers in `tests/CamisPanel.php`
  seeded once for the app to fill in (Phase 130).
- A field may be required while a boolean field of its type is on (`requiredWhen: {on}`), which the
  Filament admin's form enforces; a field's `label` names it on the admin's form and in its errors;
  an embedded panel fetches no web font or avatar from a third party; the Filament admin's forms
  now hold numbers to their `min` and `max`; and an embedded panel opens a single type's one entry, as a settings form (Phase 130).

- IR endpoint `throttle.per: "account"`: each signed-in account has its own budget, whatever address
  it shares; a caller without one counts by address, as before. The Strapi target counts it per
  address (a downgrade gap).

### Changed

- A validation error thrown in a hand-written endpoint of the Filament target's Strapi API style
  answers each field in `details.errors` (`path`, `message`, `name`), as Strapi's validator does,
  where `details` was empty. The message is the first error's, as before.

- IR `accounts.signUp`: a sign-up screen. Its hook sees each sign-up, by password or a provider's
  first sign-in, before any account is made, with fields the visitor sends that no account keeps,
  and refuses it (`CamisSignUpRefused`, a 400 with its message) or gives one of `roles`. On the
  Filament target's Strapi API style (Laravel storage) a provider's first sign-in answers 400
  `Finish signing up` until the client sends the fields to `POST /api/auth/:provider/sign-up`. The
  Laravel API style, Strapi's storage layout, the Strapi target and Express report it as an error
  gap. A project that does not ask for it is generated as before, with one route added that answers
  404.

- A filament target's `modelTraits` in `camis.config.json`: the project's own traits (in its
  protected folder) that each generated model uses, by content type, after camis's own. An unknown
  content type, the built-in user, a name that is no PHP class name and a trait whose short name the
  model already uses are errors. A project that does not set it is generated as before.

## [0.3.0] - 2026-12-29

Run `camis upgrade`, then `camis build`, for every app built before (#147, #131).

### Added

- A captcha on sign-up, on the Laravel app's Strapi API style with either storage layout: with
  `TURNSTILE_SECRET_KEY` set, `POST /api/auth/local/register` and GraphQL's `register` need the token
  Cloudflare Turnstile's widget gave the visitor, in the header `X-Captcha-Token`, which CORS then
  allows. A missing token answers 400 `Please complete the captcha.`; one Cloudflare refuses, or that
  cannot be checked, 400 `The captcha was not accepted. Please try again.` An app that does not set
  it answers as before (DEPLOY.md, Sign-up captcha). An app whose environment already had the
  variable, unread until now, asks for the token from its next build on.
- IR `accounts.emailChange`: an account changes its address by a link mailed to the new one (#162).
  The Strapi target and the Strapi API style generate the same routes and answers:
  `POST /api/account/email-change` (with the current password), `/resend` and `/confirm`, and the
  type `EmailChange` a waiting change is looked up and cancelled as; the Laravel app adds three
  GraphQL mutations and the OpenAPI paths. Whether an address is taken is in no answer, only the
  code's hash is kept, a waiting change ends with the password or address it was asked with, and
  confirming ends every session and tells the old address. The server alone writes a waiting change,
  whatever a token or an administrator's role may do, and no webhook has its address.
  `expiresInMinutes` and the `mails`' texts
  are the IR's; `CAMIS_EMAIL_CHANGE_URL` (required) and `CAMIS_EMAIL_CHANGE_PER_HOUR` the
  environment's. A Laravel app that stops asking for it keeps the table `email_changes`: that
  `camis build` prints the statements that drop it, to run before the option is turned on again (a
  link mailed before would still work, whatever became of the password). The Laravel API style and
  Express report `emailChange`; the Strapi storage layout
  leaves the routes to the Strapi app (`endpoint`). A project that does not ask for it is
  generated as before.
- Expired changes of address are deleted each day at 03:41 too, not only by the next ask (#167). The
  Strapi target adds the task to Strapi's cron, whatever the project's `cron` settings; the Laravel
  app to Laravel's scheduler, which needs `php artisan schedule:run` called every minute (DEPLOY.md
  has the line). The project's own tasks run as before, also when the sweep fails.
- The Laravel app begins a confirmation, an ask or a resend again when the database ended it for a
  deadlock, up to 8 times; if it stays so the answer is 503 and the link still works (#167).
- `camis scaffold filament` gives the migrations Sanctum and Spatie publish the same names each time
  (`0001_01_04_000000_create_personal_access_tokens_table`, `0001_01_04_000001_create_permission_tables`),
  where they had the build's time (#167): a project whose deployment scaffolds the app anew failed at
  `php artisan migrate` from the second one on, the tables being there already. A database deployed to
  before needs no step: the next `migrate` records the two under their new names and changes no table.
  An app scaffolded once and kept is as it was. The scaffold no longer migrates: composer's
  `create-project` and `install:api` did, on whatever database the environment named. Run
  `php artisan migrate` after the build.
- **Deploying a Laravel app on Strapi's storage (`storageLayout: "strapi"`):** once its `.env` names
  Strapi's database, run
  `php artisan migrate --force --path=database/migrations/0001_01_01_000001_create_cache_table.php`,
  or set `CACHE_STORE` to `redis` or `memcached` (#167). The throttles count in Laravel's cache, by
  default in tables Strapi does not make, and without them every sign-in answers 503. An app had them
  only if the environment named that database while it was scaffolded; there the command does nothing.
  `camis scaffold`, `camis upgrade` (`--migrate` too) and `DEPLOY.md` give it in place of a plain
  `migrate`, which adds Laravel's other tables to Strapi's database.
- **Changed for a project on Strapi's storage with migrations of its own:** `camis upgrade --migrate`
  ran them and no longer does (#167). Run each by itself:
  `php artisan migrate --force --path=database/migrations/<file>`. `camis upgrade`, with `--migrate`
  or without, names each file with its command.
- **Upgrading a Laravel app that has a table `email_changes`:** the first `php artisan migrate` with the
  flow drops it and makes the flow's, if it is empty or has exactly the flow's columns (#167). The
  links waiting in it stop working, so whoever had asked asks once more; this goes for projects
  already built from `master` with `accounts.emailChange` too. A table with other columns and rows, an
  audit of your own say, is not touched: `migrate` (and `camis:schema-sync`) fails, naming the rows
  and the columns that differ. Copy what you want to keep to a table of another name, empty this one
  (`DELETE FROM email_changes;`), and run it again.
- Ending an account's sessions from a project's own code, on both targets (#159):
  `endSessions(strapi, userId)` from `src/accounts/sessions`, and
  `\App\Support\StrapiSessions::end($user)`.
- IR hook trigger `afterPasswordChange`, on the built-in User only, whoever sets the password (#159).
  It is given the fields it names, `id` among them, never the password or its hash (`hook_field_secret`)
  nor another field its target keeps private (`accountHookSecret`, an error),
  and runs in the write's transaction: one that throws undoes the change.
- The Strapi target reads users-permissions' session settings from the `CAMIS_*` variables the
  Laravel app reads (`CAMIS_JWT_MANAGEMENT`, `CAMIS_JWT_LIFESPAN`, `CAMIS_ACCESS_TOKEN_LIFESPAN`,
  `CAMIS_MAX_REFRESH_TOKEN_LIFESPAN`, `CAMIS_IDLE_REFRESH_TOKEN_LIFESPAN`, `CAMIS_SESSIONS_*`), each
  Strapi's default when unset (#159).
- Limits an hour per account, whatever address the caller has, each off unless set (#159):
  `CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR` (sign-ins to one name) and
  `CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR` (changes of password and account deletions) on both
  targets, and `CAMIS_ACCOUNT_MAIL_PER_HOUR`, which the Laravel app had, on Strapi too.
- IR `writable: false` on a content type's own scalar field: the server alone writes it. Strapi
  gets a non-writable attribute; the Strapi API style refuses it in a body with 400
  `Invalid key <field>`; the Laravel API style leaves it out of the input; the admin form shows it
  disabled; Express refuses it in any write with 400 `Invalid key <column>` (#100). On Strapi
  the Content Manager is held to it too (#160, under Changed).
- IR `writable: "create"` on a content type's own scalar field: a client gives it when the entry is
  created and never changes it (#100). The Strapi API style and Express refuse it in an update with
  400 `Invalid key`; the Laravel API style takes it on create alone; the admin form takes it on
  create (required there when the field is) and shows it disabled on edit. A field keying an upsert cannot be create-only. The
  Filament MCP server's update tool reports `createOnlyField`; Strapi is held to it (#160, under
  Changed).
- IR `onDelete` on a content type's own manyToOne or oneToOne relation: `restrict` refuses deleting
  the linked entry while a row links to it (409, nothing deleted), `cascade` deletes the linking
  rows with it, `setNull` empties their link (an optional relation only); unset keeps each target's
  behaviour (#100). A cascade deletes the linking rows whatever the caller's grants on them: the
  option makes them part of the linked entry. Filament: the foreign key states it and the linked
  entry's model (`GuardsDependents`) refuses or cascades in the delete's transaction, through each
  dependent's own model (its files and links go too), on the API, the admin and the MCP tools; an
  error where a row's delete is not its entry's (the linked type keeps drafts or locales) or on
  Strapi's storage layout. Express: the foreign key states it; SQLite's refusal answers 409 as the
  other databases' do, and a polymorphic link table's rows now go with the row holding them.
  Strapi: `setNull` is what its link tables do; `restrict` and `cascade` are applied by the
  generated project (#155, under Changed). A
  database an earlier build made keeps the foreign key it had: on Filament `camis build` prints,
  for each relation stating onDelete, the migration to add under `protected/database/migrations`
  (drop the foreign key, add it again with the new rule); on Express apply the schema as usual
  (`npm run db:push`). A cycle of cascades (a task's parent task, two types cascading from each
  other) ends: one delete reaches each entry once, and a delete that failed and was rolled back
  leaves the next delete of the same entry whole. On Filament a relation to the built-in user that
  restricts or cascades is an error, the app's own user model applying neither.
- IR `mimeTypes` on a media field: the types of file it links, each exact or a whole kind as
  `type/*`, within `CAMIS_UPLOAD_ALLOWED_TYPES` (#100). The Strapi API style refuses a link to a
  file of another type with 400 `File type '<type>' is not allowed in <field>`, however it is
  written (set, connect, a component's, GraphQL, the MCP tools, an upload linking itself with
  `ref`/`refId`/`field`), and its admin picker lists and takes only those types. The Laravel API
  style's admin upload takes only those; its API (a path as text), Express (text) and Strapi (kinds
  alone) report `mediaMimeTypes`. `camis:import` restores links as they were exported.
- The Strapi target's `config/api.ts` reads the REST default and maximum page size from
  `CAMIS_REST_DEFAULT_LIMIT` and `CAMIS_REST_MAX_LIMIT` (25 and 100 when unset), as the Strapi API
  style does. On both, a value that is no whole number (and a default below 1) is the unset one, a
  maximum of 0 or below caps nothing as before (written to Strapi as -1, the only maximum its
  `withMaxLimit` reads as no cap), and a default above the maximum is held to it.
- IR endpoint `middlewares`: hand-written middlewares around an endpoint's handler, run once the
  caller is let through (Strapi's route `config.middlewares`, the Strapi API style's
  `CamisEndpoints`), seeded once; the Strapi import reads `global::` ones back.
- camis writes `public/.htaccess` for Apache on every Filament app: no dot-file, no script but
  `index.php`, every upload as a fixed type (only images, videos and sounds inline, anything else
  downloaded), no folder under the uploads answered (404, never its index file), nor any other
  folder holding an `index.php`, and no file Apache serves but the front controller (`index.php` at
  the site's root, or beside the app's `artisan` for an app in a folder of a site) handed to a
  handler. `.var`, `.map` and
  `.asis` files (type maps, image maps, send-as-is) are not served, source maps included, nor
  stored by the upload API. Edits made to it by hand are lost on the next build: keep your own in
  `protected/public/.htaccess`, which replaces camis's whole file (`camis build` says so).
- `camis build` records what it mirrors from `protected/` in `.camis/protected.json` and deletes
  what it mirrored before and is gone, unless it changed since; it says when a protected file
  replaces a generated one, skips links in `protected/`, and never deletes a recorded path outside
  the app or through a link. The first build after upgrading only records: delete files you removed
  from `protected/` before then by hand.
- `camis scaffold --laravel <constraint> --filament <constraint> --lock <composer.lock>` pins the
  framework or installs exactly a lock's versions.
- A grant's condition may read the entry a relation links to: `record.<relation>.<field>` (one hop,
  an owning manyToOne or oneToOne, a field of the target's own), so `record.property.ownerId ==
  user.id` grants an event's owner without copying the owner onto it (#99). An entry whose relation
  links nothing is denied under every operator. Deeper paths are refused (`relation_path_too_deep`),
  as is a path naming no such relation or field (`unknown_relation_path`), in a condition and a
  field rule's `when`. Filament (Strapi API style): lists and counts scoped with `whereHas`, each
  read, update and delete checked on the linked entry as it is now, a create checked on the entry as
  written, and an update checked again after its write, both inside the write's transaction (403,
  nothing kept). Express: the same, the linked entries read in one query per relation, also for an
  entry a polymorphic relation links. Strapi: lists filtered through the relation, reads checked on
  the populated entry; a create condition reading a path is an error gap (Strapi cannot look before
  the entry is written), and a role whose update condition reads a path may not write that relation
  (403; `apiRelationPathMove` says only a role no condition restricts moves the entry). The Laravel
  API style reports, as the error `laravelApiCondition`, each non-admin role that reads or creates
  under a condition (any condition, a path or not); an update or delete condition it checks. An
  admin role's condition holds in the Filament admin and its MCP tools on the Strapi API style over
  Laravel storage: the create and edit pages check the entry as written in their transaction; every
  relation picker, relation filter, dynamic zone relation and media picker offers, and so newly
  links, only the entries the account reads, while a link the entry already holds to one it cannot
  read is kept by a save that leaves it, shown as `An entry you cannot read` and never found by a
  search; a relation picked on its side that holds no key (a property's events) moves a row of the
  other type only where the account may update it, checked before the write and on the row as
  written, the save rolled back otherwise (the REST API's writes of that side check only that the
  rows are readable, as Strapi's do); the MCP tools reach only the rows the admin lists, check a
  create and an update on the entry as written, a delete on each row, publish and unpublish as
  update and publish (as the REST publish does), and discard as update. Strapi's super admin (the
  `super-admin` role the project makes, holding none of the IR's admin roles) is held to no role's
  condition: its token's permissions decide, as Strapi decides its super admin. Any other admin
  account (a role the IR does not name, permissions given directly) is held to the IR's roles, as
  the panel holds it.
- IR `maxBytes` on a json field: the most bytes its value's JSON takes in UTF-8. Express and the
  Strapi API style refuse a longer value with 400 (`<field> must be at most <n> bytes as JSON`), a
  component's too, counting the value as JavaScript's `JSON.stringify` writes it: an object as the
  object sent even where its keys run 0, 1, ..., and a number as JavaScript writes it (the shared
  vectors `JSON_BYTES_VECTORS`); Strapi, the Laravel API style and the Filament admin form report
  `jsonMaxBytes` (#100).
- A target in `camis.config.json` may name its own `protected` folder, mirrored into it in place
  of the project's, so PHP seams stay out of the Strapi project and TypeScript ones out of the PHP
  one (#100).
- The Strapi target writes `config/plugins.ts`, setting the upload plugin's `security`
  (`allowedTypes`, `deniedTypes`) from `CAMIS_UPLOAD_ALLOWED_TYPES` and
  `CAMIS_UPLOAD_DENIED_TYPES`, as the Filament target reads them (#100). A project that keeps its
  own `config/plugins.ts` in `protected/` replaces it (`camis build` says so).
- The Strapi and Filament targets report `unreadableRelationWrite` for each relation a role writes
  to a type it cannot read, whatever the type: Strapi's sanitizer drops such a relation from the
  write (#100).
- IR `trim: true` on a `string`, `text`, `email` or `uid` field, a component's included: white
  space and the characters that show as nothing (no-break, zero-width and other Unicode spaces,
  soft hyphens, byte order marks: the 65 code points Laravel's `Str::trim` takes off) come off the
  value's ends before it is checked and stored, and a value holding nothing else is no value (null,
  refused where the field is required) (#160). Strapi trims every write through its document
  service (the content API, the Content Manager, the project's own code), Filament in the admin
  form, the API's validator and the model's cast (`app/Casts/TrimmedText.php`), Express in the
  body. Strapi's admin form no longer checks such a text's pattern and maximum length in the
  browser, on the text as typed, and shows the server's answer instead; it still checks an e-mail
  address there (`trimForm`, a downgrade). One set of vectors (`TRIM_VECTORS`) holds the targets to
  the same characters. The builtin user's fields cannot be trimmed so (`builtinUserRule`).
- `keptRegistrations` on a Strapi target in `camis.config.json`: the protected files that do
  themselves what the generated file they replace does (#156, under Changed).

### Changed

- **A field a grant assigns from the session user is no role's to write on Strapi, as on the Laravel
  targets (#136).** A role that may update a type without assigning its owner named itself the owner
  of another's row, and deleted it with its own account. What any caller sends there is now dropped,
  an administrator role's and a token's too; the role whose grant assigns it still owns what it
  creates. Such a role is no longer given `user.find` for it, so `GET /api/users` answers it 403 and
  a populate of the owner is empty, unless another grant asks for them; the first boot takes the
  permission back where a boot of camis recorded giving it. **Upgrading:** a client that set or
  moved an owner through the API does it in the admin panel or by a hook; the request is still
  answered 200, with the owner as it was. The boot's log names each permission it takes back, and the
  role: one an administrator ticked for a role camis had given it to is ticked again there.
- **Nor is it written from the user's side of the relation (#136).** `POST` and `PUT /api/users` took
  the user's inverse of an assigned relation, `{"memos": [7]}`, and made memo 7 that user's, for a
  role, an administrator's included, or an API token that may write users. It is dropped there too,
  from every caller, and from a registration whose `allowedFields` names it. The Content Manager
  writes it as before.
- **On Strapi a custom API token now acts on the routes camis serves, as far as its scopes go
  (#115).** Each answered it 403. It stays refused an action some role holds under a condition, any
  type from which a file or a polymorphic relation is reached, and the upload API; entries a role
  reads under a condition stay out of what it populates and filters, and the owner a grant assigns
  is not its to write. The build reports each as `apiCustomToken` (downgrade), with what a
  full-access or read-only token is not held to. The Strapi API style of the Laravel target holds no
  token to a condition, a custom one included, and its build now reports that by the same name; it
  serves them as before. **Upgrading:** review the scopes of the custom tokens a project has: one
  that was refused may now read and write what they name.
- **On Strapi a filter or a sort inside a populate needs the `find` of what it goes through (#113,
  #111).** `populate[writer][filters][role][type]=x` told which role a user has, and the like
  whether an entry of any type, one the caller may not read included, held a value: for a role and
  for a custom API token, in every project. Each is now 400 `Invalid key`, as Strapi answers one
  outside a populate. On a content type's route open to anyone every one through a relation is
  refused, as Strapi refuses those outside a populate there; on a users-permissions action the
  project opens, only those inside a populate are: Strapi holds nothing of it to a grant.
  **Upgrading:** a client that filters a populate through a relation needs the grant to read its type, and the
  project's own code that validates a query by `strapi.contentAPI` hands it the request's `auth`.
- A generated Strapi project reads `ENCRYPTION_KEY` in `config/admin.ts` (`secrets.encryptionKey`),
  and its `.env` is seeded with one (#115). **Upgrading:** camis leaves a `.env` that is there
  alone, so add the line; without it Strapi warns, as before, and shows an API token only when it is
  made.
- **Generated Strapi projects run on Strapi 5.67.0, from 5.48.0 (#165).** On PostgreSQL, updates of
  an entry sent together with its deletion ended the 5.48 server's process; the update now answers
  404 and the server goes on. `package.json` also pins `@strapi/admin` and `@strapi/data-transfer`:
  Strapi's packages take any 5.x of them, so npm put a newer release beside the pinned one. The
  generated project's guards follow what Strapi changed: the new `GET /api/upload/files/page` is held
  to the rules of the media library's list, and an entry a write links by its row id is checked in
  every version, since Strapi now links the version in the written entry's own status.
  **Upgrading** a project built before: back up its database, run `camis upgrade` (or `camis build`),
  then `npm install` and `npm run build` in the project, on Node.js 22 or later; Strapi migrates its
  database at the first start, and tokens issued before still hold. A project that protects its own
  `package.json` moves its `@strapi/*` versions by hand. What Strapi itself does otherwise since:
  - With `CAMIS_JWT_MANAGEMENT=refresh`: a logout ends the sign-in it is sent with, and every one
    only with the body `{"scope": "all"}`; a refresh token already used is refused, where it gave the
    same new one again; and an account may list and end its own sessions (`/api/auth/sessions`).
    Either way camis ends the whole sign-in: every token given before and after a refresh, one under
    way included, where Strapi ends the one session named; the account's other sign-ins go on. A
    logout ends the sign-in of its access token always, and that of the refresh token in its cookie
    or body as well, another account's only by a token still good; Strapi ended the refresh token's
    alone, or neither where it was another account's (#167). One the database refuses, of all
    sessions or a device's too, answers an error and keeps the cookie, no longer 200. Strapi gives the
    authenticated role that in a new database only, so an administrator turns it on in an existing one
    (Users & Permissions, `getSessions` and `revokeSession`).
  - A project's hook on the built-in User must await its database work: what it leaves for later
    fails, as the change's transaction is over.
  - Deleting only the draft of an entry answers 400 rather than 500. A filter on a boolean by what is
    none answers 400, where it read as `false`, and one Strapi would have dropped (an object where a
    value goes) 400, where it gave every row. Other values PostgreSQL cannot read still answer 500: a
    filter on `id` by `abc` or `99999999999`, a NUL character, `$startsWith` on a boolean.
  - A sign-in provider's callback works only in the browser session that began it.
  - Several files that are none read `[]`, not `null`; `populate=genres,price` is taken as a list,
    and `populate=true` is refused with 400.
  - A `string` over 255 characters is refused with 400 on SQLite too, which stored it.

  What it does otherwise and camis keeps as it was, or mends:
  - Registrations and changes of accounts through users-permissions (a forgotten or reset password,
    `PUT /api/users/:id`) would now be sent to every webhook on `entry.create` or `entry.update`, the
    account's related entries whole. They are sent only to a webhook that names accounts:
    `"contentTypeEvents": { "plugin::users-permissions.user": ["entry.create", "entry.update"] }`, on
    a webhook of its own (Strapi drops it where the same one listens to the event for every type).
    A related entry is there by its `id` and `documentId` alone. Edits in the Content Manager are
    sent as before.
  - An admin role camis seeds holds its permissions on a type that keeps locales: they now name every
    field (or the one a rule names) and every locale, where they named none. On 5.48 such a role could
    create an entry of the type, but its list was empty and it could neither open, edit, publish nor
    delete one; 5.67 would have deleted the permissions at each start. **An upgraded project's
    administrators therefore gain, in every locale, what the IR grants their role on these types**;
    take out of the IR, before the first start, what one should not have. A locale added later is
    theirs after the next start.
  - The Content Manager answers a write of an entry, and any read of a single type, with the entry's
    other locales whole, so such a role would read there the fields it may not read. In a project
    whose roles are seeded, the admin's answers tell of the other locales of a type of the project's
    by their ids, locale, status and dates alone, as its list does.
- A change of an account's password, or of its address, ends every session and token the account
  has, whoever makes it (its owner, a reset, an administrator's edit, the project's code), on both
  targets, and no sign-in, refresh or second change that began before it outlives it (#159). The
  request that made the change is answered with a new session; codes mailed before it are taken
  back, and a request whose session has ended meanwhile neither edits nor deletes its own account.
  Strapi's default token is stateless: a random stamp per account, in the table
  `camis_account_stamps`, is carried by its tokens and renewed by a change, so an upgrade signs
  nobody out. With `CAMIS_JWT_MANAGEMENT=refresh` an access token is refused as soon as its session
  has ended, a logout included, rather than when it expires. A write past the query engine or the
  model's events (SQL, `saveQuietly()`, a data transfer) ends nothing: DEPLOY.md says which.
  **Upgrading:** clients must keep the token a password change answers with. Every Strapi project
  now has `src/accounts/`, `src/database/failed-queries.ts`, a users-permissions extension and a
  `DEPLOY.md`; where a project's protected folder holds that extension, camis registers what it does
  in `src/api/camis-safeguards/index.ts` (#156), so nothing need be copied into it. A token from
  before a password change made before the upgrade stays valid until the account's next change:
  `endSessions` ends it. Laravel needs `CamisAuthServiceProvider` in
  `bootstrap/providers.php`, as before.
- A failed query's error keeps none of its values: the log, an error tracker and, on Strapi, the
  answers of users-permissions' controllers have the statement with its placeholders and the
  driver's code (#159). A statement that may hold a value of its own is withheld but for its first
  word, and a number written into one shows as `?`. A job's row in Laravel's `failed_jobs` keeps them.
- An account is given only an address that every mailer sends as it stands and every database
  compares alike, at registration, through `/api/users`, in the admin and by a sign-in provider, on
  both targets, and on Strapi in every write through the document service (#159): printable ASCII, at most 254 characters, no quoted local part, address literal
  or single-label domain, an international domain in its `xn--` form; anything else answers 400
  "email must be a valid email". An account that already has another keeps it and signs in. A
  provider's sign-in no longer finds an account whose address only looks like the provider's (a
  Kelvin sign for a k, or, on MySQL, an é for an e).
- A project's hooks on the built-in User run, on both targets (#159): Strapi emitted them for a
  content type no project has. A hook on publishing an account is reported (`hook`).
- **What a protected file replaced is no longer dropped on the Strapi target (#156).** A protected
  copy of `src/index.ts`, `config/middlewares.ts`, `config/server.ts` or the users-permissions or
  i18n extension replaced the generated file whole, and with it the roles' seeding, the endpoints'
  guards, the scheduled tasks, relations' inverses on the user, `DELETE /api/users/me` and
  `onDelete`, without a word. camis now registers what the copy may have dropped in
  `src/api/camis-safeguards/index.ts`, an API module Strapi always runs; a copy that kept the
  generated lines has each run once. A protected copy of a file that itself enforces (under
  `src/permissions/`, `src/on-delete/` or `src/safeguards/`, an enforced controller, the endpoint
  guards' middlewares, the upload extension) cannot be made up for: it fails the build with a
  `protectedRegistration` error naming the file. **Upgrading:** remove such a copy, or, where it
  does all the generated file does, name it in the target's `keptRegistrations`. A project that
  protects none of these files is generated as before.
- **Strapi's Content Manager is held to a field stated as `writable: false` or `"create"`**
  (#160): a create, update or clone that would change it is refused with 400 `ValidationError` at
  the field, and the form shows a server-owned one as not editable; the content API's update
  refuses a create-only one with 400 `Invalid key`, as the Strapi API style does. In a localized
  type the first version of an entry in a locale is a create for what each locale keeps, and holds
  to the entry's value of what they share; of two sent at a time the second is refused as an
  update is. The builtin user's fields are not held to it: a `writable` stated there is a
  `builtinUserRule` gap. The project's own code writes both as before. `serverOwnedField` and `createOnlyField` stay downgrades there for
  what goes round it (restoring a version from content history, a data transfer).
- The Strapi and Filament targets read a pattern alike (#160). The Filament admin form ran it
  without PHP's `u` flag, byte by byte, so `^[äöü]+$` refused or let through the wrong text; the form and the API now
  run one PCRE reading what JavaScript reads (`\d`, `\w`, `\s`, `\b` and `.` as JavaScript's, so
  `\d` no longer matches an Arabic digit). Strapi compiles a pattern without JavaScript's `u` flag,
  so one naming a character beyond U+FFFF, or a Unicode property (`\p{L}`), answered 500 or matched
  the wrong text: it is written out for Strapi. A pattern naming half of a surrogate pair, which
  PCRE cannot, is a `patternSurrogate` error on Filament, and one PCRE does not compile (a
  lookbehind for text of no one length, such as `(?<=a+)b`) a `patternSyntax` error; every write
  of such a field failed there. Two differences are left. A pattern that names no such
  character or property counts one in the text as two on Strapi and as one on Filament, so `^.$`
  refuses an emoji on Strapi alone. And a reference to a group inside a repeated part
  (`^(?:(a)|b)*\1$`) may match other text, as JavaScript empties the group each time round and
  PCRE does not. Express still enforces no pattern.
- A content type's plural that no path can hold as stated (a space, an accent, punctuation) is
  written in kebab-case, the same on every target (`Field Devices` is served at
  `/api/field-devices`) (#160); Strapi refused to start on it. One nothing can be derived from is
  the IR error `invalid_plural_name`, naming the content type. **A plural beginning with a digit
  (`3d-models`, `2024s`) is such an error now:** `camis build` took it before, but Strapi refused to
  start on it, and the classes and variables named by it are no PHP or TypeScript, so that neither
  the Filament app nor the Express one ran; state another in `names.plural`. Two types whose
  plurals are written as one (`Data points` and `data_points`, or `café items` and `cafe items`)
  would overwrite each other's files and are the IR error `duplicate_plural_name`, as is a plural
  another type is named by, on which Strapi refused to start.
- A field the IR puts on the builtin user that a target's own users do not hold is a
  `builtinUserField` gap naming it (an error for a relation another type's side names, which kept
  Strapi from starting), and a rule stated there that the target does not apply a `builtinUserRule`
  one; both were dropped without a word (#160). The Filament app's Content-Type Builder no longer
  lists such a field.

- The Strapi target applies a relation's `restrict` and `cascade` instead of reporting an error
  gap, so a project stating them builds for Strapi and both targets answer alike (#155). The
  project's users-permissions extension (`src/extensions/users-permissions/strapi-server.ts`, not
  `src/index.ts`, which a protected folder may replace) registers `src/on-delete/guard.ts` (the
  rules in `src/on-delete/rules.json`, each relation by its API name) as a document service
  middleware, which every delete through Strapi passes: the content API, the Content Manager's
  single and bulk deletes, account deletion and the project's own `strapi.documents(uid).delete()`;
  the extension also guards its user service's remove (`DELETE /api/users/me`,
  `DELETE /api/users/:id`), and, where a type the rules name keeps locales, an i18n extension
  guards an administrator's delete of a locale, which deletes every entry in it through the query
  engine (409 while a `restrict` links to one; `cascade` where it is a document's last locale; one
  transaction; an entry another request adds to the locale meanwhile refuses it with 409, rolled
  back, the extension counting what i18n's delete removes through Strapi's database lifecycles,
  which Strapi's data transfer disables for the whole process while a remote transfer, a push or a
  pull, holds its websocket open: a transfer token's holder can make a locale's delete skip the
  check meanwhile, which the content API and Content Manager cannot; do not delete a locale during
  a transfer, and issue no transfer token not needed). Each relation applies in the order it is declared, as on Filament (a
  cascade first may take an entry a later restrict would have counted). `restrict` refuses with 409
  and the Filament target's body (`HttpError`, "This entry cannot be deleted while other entries
  link to it.", nothing deleted) while any version or locale of an entry links to what the delete
  removes; `cascade` deletes each linking document first, every version and locale, through the
  document service so its own rules apply, read 100 at a time, each document once (cycles end),
  in the delete's transaction, whatever the caller's grants on them, as on Filament. Only a
  delete of the whole entry cascades: a locale's delete while another remains refuses as
  restrict says but cascades nothing (`onDeleteLocale`), unpublishing and discarding a draft
  apply nothing (`onDeleteVersion`), and a delete whose filters leave part of an entry it cascaded
  from is refused with 400 and rolled back, as is a delete naming no `documentId`. On PostgreSQL
  and MySQL the delete locks the entries it removes (`SELECT ... FOR UPDATE`) and reads their links
  with locking reads, so another request linking an entry to them meanwhile waits and then fails
  its foreign key check, and one that linked before is seen (on PostgreSQL the delete's own
  transaction runs at read committed, whatever the server's default); Strapi removes only the
  entries locked, and an entry the document gains meanwhile (a publish's new version, another
  locale) starts the delete again, or, gained after its check, is refused with 409 rather than
  left (SQLite runs one write at a time). Two
  deletes cascading into each other can deadlock: the database gives one up, which starts again
  (up to five times) or, once Strapi has begun removing its entries or inside a transaction the
  caller opened, answers 409 ("This entry changed while it was being deleted: send the delete
  again."). A delete past them, a query engine call, a plugin doing so, a data transfer import,
  SQL, or Strapi's own removal of a type's entries in its other locales on the boot after it stops
  keeping locales, or of its drafts on the boot after it stops keeping drafts, only unlinks (`onDelete`, a downgrade, and DEPLOY.md).
  On Filament a relation into a type with drafts or locales, or into the built-in user, stays an
  error there. **Upgrading:** a project that states no `restrict` or `cascade` generates as before.
  One that does can now name a Strapi target: `camis build` writes `src/on-delete/`, registers it in
  the users-permissions extension and adds `@strapi/utils` to `package.json` (run `npm install`). A
  project whose protected folder holds `src/extensions/users-permissions/strapi-server.ts` must
  call `guardDeletes(deps.strapi, onDeleteRules)` in the plugin's `register` and wrap its user
  service as the generated file does, and one holding `src/extensions/i18n/strapi-server.ts` wrap
  i18n's locales service (`camis build` warns of each file it replaces); one whose protected
  folder holds `src/index.ts` needs nothing.
- A Laravel API style project whose non-admin roles read or create a type under a condition no
  longer builds: `laravelApiCondition` is an error, as its list served every row and its store
  any create, whatever the condition. Use `apiStyle: "strapi"`, or hold those actions outright.
- Debug is forced off unless `APP_ENV` is `local`, `development` or `testing`, whatever `APP_DEBUG`
  says (`bootstrap/app.php` hands the app to `App\Support\CamisBootstrap`, added by
  `camis upgrade`). A misspelt `APP_ENV` now runs without debug.
- Every answer carries the security headers (admin pages with `CAMIS_PAGE_CONTENT_SECURITY_POLICY`,
  Laravel's own 404, 405 and 500, preflights), each once, and no `X-Powered-By`.
  `Strict-Transport-Security` is sent over http too once `CAMIS_HSTS_MAX_AGE` is set, so it reaches
  browsers behind a TLS-terminating proxy (browsers ignore it over http).
- A database that cannot be reached or a deployment left unfinished (a lost connection, refused
  credentials, no room, a shutdown, a locked or unwritable SQLite file, a table or column the schema
  lacks) answers 503 `ServiceUnavailableError` on the Strapi API style instead of 400. Only those
  listed failures do: any other the database reports (a constraint, a value that does not fit, a
  statement cancelled or a transaction aborted because of one) is still 400, so no input makes a 503.
- The credential and content API throttles key each address, name and mail address by an HMAC
  under `APP_KEY`: counts in progress start again after the upgrade. Without an `APP_KEY` a
  throttled route answers 500, as Laravel's sessions and encryption already fail without one.
- CORS names a listed origin only to a request from it, and every answer varies by `Origin`.
- The Strapi target sets `strapi::security` (nosniff, referrer policy, frame options, HSTS) from
  the `CAMIS_*` variables and drops `strapi::poweredBy`.
- The Strapi target gives a unique field a unique index on its column where one row holds each
  entry (no draft and publish, not localized). Strapi creates it as it starts and fails to start
  while rows already repeat a value: on an existing project, find and fix them first
  (`camis build` warns of each indexed column).
- Filament's export and import download routes answer 404 instead of 500.
- A pattern's `$` and the email check no longer pass a value with a newline after it on PHP.
- A guarded endpoint refuses a body sent with a `Content-Encoding` (415).
- The IR validator refuses a key a field's type does not take (`unknown_field_key`, located at
  the field) instead of dropping it: a misspelt bound, `ai` on an email field (#100).
- `pagination[page]` far past the last page answers an empty page on the Strapi API style instead
  of 500 on every database (the offset overflowed PHP's int); a page below 1 reads as the first.
- A deadlock or serialization failure (PostgreSQL 40P01, 40001; MySQL 1213, 1205) stays a 400 on
  the Strapi API style, not a 503: concurrent requests a client sends can cause one, and no input
  may cause a 503 (pinned in `DatabaseFailureTest`).
- The Strapi bootstrap seeds each admin permission once per role, action and subject: a restart
  no longer adds rows (#100).
- On the Strapi API style a json value holding a number past a double (`1e400`) is stored with null
  there, as Strapi stores it (JavaScript reads it as Infinity, which its JSON writes as null), and
  `maxBytes` counts it as null (the shared vectors `JSON_STORED_VECTORS`): it failed with 500, and
  with `maxBytes` raised a PHP warning. A multipart body is refused with 400 before anything is
  counted, as Strapi 5 refuses it.
- Express answers a wrong value for a column's kind (an object for a string, a NUL, a string for a
  number, a date not written `YYYY-MM-DD`, ...) with 400 on every write instead of a database
  failure or a value stored as another; a foreign key no row holds is 400, a delete another row
  still links to 409. Dates and times are handed to the database as its column takes them (#128).
- A unique text or rich text is a string column its index can hold on Filament and Express
  (`uniqueText` past it); the Strapi target reports `uniqueIndex` for it (#128).
- The Laravel API style's bound check refuses a value that is not a string (`nullable`, `string`,
  `max:<n>`) rather than taking an array's count (#128).
- The MCP server's tool `argumentsSchema` describes a dynamic zone's typed members (#128).
- A generated Express project typechecks with its own `typecheck` script (`tsc --noEmit`, Bundler
  resolution) (#128).
- The Express routes of a type whose only writable fields are polymorphic relations typecheck (their
  field list had a hole).
- The media library keeps a file's `focal_point`, `formats` and `provider_metadata` as `jsonb` on
  PostgreSQL, as Strapi does: the admin's media picker failed there whenever a file was picked
  (Filament selects distinct files, which PostgreSQL cannot compare by a json column). A new
  project's migration has it; on an existing PostgreSQL database change the three columns by hand
  (`ALTER TABLE files ALTER COLUMN formats TYPE jsonb USING formats::jsonb`, and the others).

### Fixed

- `php artisan migrate:rollback` works on SQLite in the Strapi API style (#169): undoing
  `add_username_to_users_table` failed there, as the column went before its unique index. Rebuild the
  app before rolling one back. Two rollbacks mind the rows now:
  - `allow_users_without_password` refuses while an account has no password (made by a sign-in
    provider), and changes nothing itself. In a full rollback the migrations after it are undone by
    then: `php artisan migrate` makes their tables again, empty.
  - `add_admin_tokens_to_strapi_api_tokens_table` deletes the admin tokens, which stayed as read-only
    tokens of the content API.

  A SQLite database on which an earlier build failed at such an account keeps a table
  `__temp__users`: drop it (`DROP TABLE __temp__users;`), then roll back again. Undoing
  `add_users_permissions_to_users_table` and `add_username_to_users_table` and migrating again leaves
  every account confirmed and unblocked, and without a username.
- On Strapi, `DELETE /api/users/me` that the database gives up for another write of the same rows
  begins again, up to five times, then answers 400 to try again, no longer 500 (#159). The project's
  delete hooks run again with each attempt.
- **A Strapi restart no longer deletes permissions of users-permissions' roles (#159).** This
  concerns projects built from master since #161 (`16e0fa16`) only; 0.2.0 and master before it are
  not affected. There each start of Strapi deleted one role's permission, so in time every role's, of
  each action it no longer found on a controller camis extends:
  - of a type with a trimmed text, `find`, `findOne` and `delete`; of one with a create-only field
    and no trimmed text, `create` too;
  - of users-permissions' `user`, where a protected copy of its extension left account deletion to
    camis, every action but `destroyMe`: `me`, `find`, `findOne`, `count`, `create`, `update` and
    `destroy`.

  **Upgrading:** run `camis upgrade` and `camis build`, build Strapi and restart it. What the IR
  grants is seeded again at that start. What Strapi gives by default (`user.me`) or an administrator
  ticked is not: tick it again under Settings, Users & Permissions plugin, Roles.
- Filament: a many-to-many relation of a type to itself (`Source.kin` to `Source`) made a table with
  one key column twice, so `php artisan migrate` failed (#170). It has a table of its own now, named
  by its field (`source_source_kin_lnk`), whose target's side is `inv_source_id`, as Strapi prefixes
  it, and is served from both sides, in link order, by the admin and by both API styles. Another
  relation beside it, before or after, changes nothing of it; DEPLOY.md says what renaming it does.
- Two many-to-many relations between the same two types (`Post.tags` and `Post.featured`, both to
  `Tag`) keep their links in one table, `post_tag`, on Filament and on Express, so each reads and
  writes the other's (#170). They still do; `camis build` now says so (`sharedLinks`). Where they are
  two sides of one relation, declare one with an `inverse` and drop the other.
- `strapi:import` left out, without a word, every link from a type to itself in an archive Strapi
  exported: a category's parent, a folder's place in another, and now `Source.kin` (#170). It took
  them for the links Strapi keeps between an entry's locales. They are imported, and one that has no
  place in the project is listed under what was not. Where a link names an entry the archive lacks,
  a many-to-many one is listed too; a to-one (a parent), whose key is on the row, stops the import,
  which then changes nothing, as such a link to another type did. An app that imported an archive
  before has to import it again to have them. `strapi:export` gives such a link the kind Strapi does
  (`relation.circular`).
- `camis:schema-sync` on PostgreSQL stopped at a type or a relation taken out of the model: at a
  table another one to be dropped still named, where a type had been put before it since, and at the
  column of a one-to-one relation, whose unique constraint it tried to drop as an index (#170). It
  drops the tables that refer to others first, by the database's own foreign keys.
- Filament on Strapi's storage layout: a to-one relation of a type to itself was read by one column
  for both sides, so by the entry's own id, and a one-to-one with an inverse by an order column
  Strapi does not make, which `camis:strapi-schema-check` refused. Both are named as Strapi names
  them (`inv_category_id`; no order column).
- Filament: a one-to-many whose key is the column another relation keeps its own in, whose migration
  failed, is a `relationKey` error (#110), at which `camis build` stops. Declare it from its other
  side, as a many-to-one with an `inverse`; where the other relation is that side already
  (`Author.posts` and `Post.author`), drop the first and give the second the inverse.
- Filament: `camis build` reports a one-to-many to the built-in user, whose key no generated
  migration makes (#110). It names the column and the migration to add under
  `protected/database/migrations`; many-to-many needs none. A project that has made the column
  itself builds as before. It is an error where the users have that column already: on the Strapi API
  style a type named `Document`, or an inverse `document`, whose key would be the users'
  `document_id`, which each link wrote over. Give it an inverse of another name.
- Express: a many-to-many relation of a type to itself had one key column twice, which does not
  typecheck and, run all the same, kept only one side of each link (#170). It has a table of its own
  now, named as the Laravel app's is. A database that has the old table (`source_source`):
  `npm run db:push` asks whether the new one is that one renamed. Answer "create table"; the old one
  held no whole link. If it has rows, a second question asks whether to remove it, with "No, abort"
  chosen: answer yes. Both need a terminal: without one, `--force` too, nothing is changed.
- Express: two relations that keep their key in one column of a type are `relationKey` errors (#110),
  at which `camis build` stops. The schema named the column twice: it did not typecheck, and run all
  the same, both relations read the same links.
- Filament and Express: a many-to-many relation whose table has the name of another relation's
  between other types, of a type's or of a component's is an error (`relationTable`). The app did
  not migrate, or read the wrong links.

### Security

- On Laravel, a sign-in that stores the password it checked again at the configured cost (after an
  import, or a change of `BCRYPT_ROUNDS`) no longer writes it over one changed meanwhile, which
  brought the old password back; it is written only where the hash checked is still there (#159).
- On the Strapi API style a create condition was not enforced at all: any role holding create
  under a condition created whatever entry it sent. The policy's new `store` ability checks it on
  the entry as written, inside the create's transaction (403, nothing kept), on the API, GraphQL,
  the admin and the MCP tools (#99).
- The Strapi target's generated rules read a relation path (`record.<relation>.<field>`) as the
  related entry's field: they read the relation's own id before, so a condition comparing a path
  with `user.id` matched whichever entry's id equalled the caller's (#99).
- The Strapi bootstrap seeded only the first admin permission of an action and subject, so a second
  grant's conditions or fields were lost; it now compares whole permissions and revokes one an
  earlier boot seeded that the IR no longer holds (#100). **Upgrading:** a project an earlier camis
  built has rows no boot recorded, which are never deleted on their own: each boot logs a warning
  naming, per role, the rows the IR does not grant and camis did not record seeding. Review them,
  then delete them or boot once with `CAMIS_ADOPT_ADMIN_PERMISSIONS=true` (read once at boot) to
  claim every row of the roles camis made and revoke those the IR does not grant; a role camis made
  is one with no `code`, which Strapi's role service always sets, so a role Strapi or an
  administrator made is never adopted (its unclaimed rows, such as Strapi's defaults on an IR role
  named Editor, are named once and again only when they change), while one a seed script or a plugin
  wrote straight to the database has none and would be. The project's `DEPLOY.md` says so.
- On the Strapi API style an admin role's MCP publish, unpublish and discard went by its read
  condition alone, so a role reading more than it may update published, unpublished or discarded
  entries it could only read; and an admin relation picker showed, and linked to, entries of a
  type the role reads only under a condition (#99).
- The Filament admin's picker of a relation's side that holds no key (a property's events, on either
  API style) unlinked and linked rows of the other type without checking that the account may update
  them: it now checks each row it moves before the write and as written, and the holder's create and
  edit pages write in a transaction, so a refused move keeps nothing of the save.
- A link written from the side that holds no key (a property's `events` or `plaque`, an event's
  `agendas`) is now an update of each row it links or unlinks, including the rows a `set` or plain
  list leaves out and the one a one-to-one link displaces: on the Strapi API style's REST, GraphQL
  and MCP tools each must pass the writer's `update` before the write and as written, inside the
  write's transaction (403 in Strapi's error envelope, nothing written), as the Filament admin's
  picker already did. A component's items (a repeatable's, a zone's, those nested in them) link
  as the same writer, the admin account included. On the Strapi target the content API refuses such a link (403) to a role
  that does not update the other type, or updates it under a condition reading that relation
  (`apiInverseRelationWrite`), and an inverse the admin-panel copy of a role writes where it does
  not update the other type outright is an error (`adminInverseRelationWrite`): Strapi's content
  manager links it unchecked. This deviates from Strapi on purpose, which lets the inverse side
  link without that check. **Upgrading:** a role that linked from the inverse side without an
  update grant on the type holding the key now gets 403 there: grant it that update, or link
  from the owning side (an event's `property`); on the Strapi target, regenerate and resolve each
  `adminInverseRelationWrite` error.
- An admin zone item's picker offered the link to an entry the account cannot read that another
  item of the same zone held, so a second item could take it: each item is now offered only what
  it holds itself (matched by its stored row, at the item the zone names, so a repeatable's item
  keyed as another zone item reaches none of that item's links). An admin duplicate copied such
  links onto the new entry: it now drops them and says some links were not copied.
- The admin's json editor answered 500 on a number past a double (`1e400`): it is stored as null,
  as the API stores it.
- A json field's `maxBytes` on the Strapi API style counted an object keyed 0, 1, ... as a list,
  shorter than JavaScript writes it, so a value over the bound was stored.
- Uploads are stored under an extension their content can be: the client's only when short and
  plain and it fits the detected type, else the detected type's or `txt`; a name that fits none is
  refused (it answered 500). Names a host runs (`.php`, `.html`, … in any part, trailing spaces
  ignored) are refused whatever the type lists say, so `text/html` can no longer be allowed. Types
  a browser runs (SVG, XML, JavaScript) are refused while `CAMIS_UPLOAD_ALLOWED_TYPES` is unset.
- `camis:import` refuses an archive's dot-files, files in folders, names a host runs and stored
  names it would not have made, and lists each skipped row.

## [0.2.0] - 2026-12-16

### Added

- `camis upgrade [--dry] [--from <version>] [--migrate]` brings an app built by an older camis up to
  this one: changelog, missing scaffold patches and Composer packages, rebuild, and a version record
  in `.camis/version.json`. `--dry` shows the diff; a failure prints the way back.
- `@camis/strapi-php-oracle` and the daily `strapi-php-watch` workflow replay every recorded Strapi
  vector against strapi-php's newest commit and open an issue when strapi-php drifts.

### Changed

- On the Strapi API style, deleting a document the caller may delete but cannot see, or that is
  gone, answers 204 as strapi-php does, and a delete clears nullable links to the document in the
  same transaction.
- A body that names a relation a role grant assigns (an owner), even as null, now answers 400
  `Invalid key <field>` when the caller cannot read its target, as strapi-php does; it was ignored
  before.
- Repeated multipart fields (several files under one key) reach the app whole:
  `CamisRequestBody` middleware, with PHP's own body parsing off in `public/.user.ini`.
- A repeatable component keeps its ids and the order it was sent in (Laravel storage layout): its
  table gains a nullable `_position`, which `camis:schema-sync` adds to an existing database; an id
  that is not the entry's answers 400 as Strapi does. Regenerate with `camis build`.
- A relation to a missing document now answers `Document with id "…", locale "null" not found`, as
  strapi-php and Strapi do (was `locale ""`). Regenerate with `camis build`.

## [0.1.0] - 2026-12-12

First tagged release: everything in [docs/PLAN.md](docs/PLAN.md) up to Phase 108. The IR and its
validator; Strapi 5 import and generation; the Laravel 12 + Filament target with Strapi's REST,
GraphQL, admin, transfer and MCP APIs on SQLite, MySQL and PostgreSQL; the Express target; and the
`camis` CLI.
