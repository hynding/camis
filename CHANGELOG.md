# Changelog

Every camis package shares this version, at major 0 ([docs/RELEASING.md](docs/RELEASING.md)).
strapi-plugin-camis has [its own changelog](integrations/strapi-plugin-camis/CHANGELOG.md).

## [Unreleased]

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
