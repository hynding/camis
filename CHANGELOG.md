# Changelog

Every camis package shares this version, at major 0 ([docs/RELEASING.md](docs/RELEASING.md)).
strapi-plugin-camis has [its own changelog](integrations/strapi-plugin-camis/CHANGELOG.md).

## [Unreleased]

Run `camis upgrade`, then `camis build`, for every app built before (#147, #131).

### Added

- IR `writable: false` on a content type's own scalar field: the server alone writes it. Strapi
  gets a non-writable attribute; the Strapi API style refuses it in a body with 400
  `Invalid key <field>`; the Laravel API style leaves it out of the input; the admin form shows it
  disabled. Express and Strapi's Content Manager report `serverOwnedField`.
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

### Changed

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

### Security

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
