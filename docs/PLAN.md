# camis — Build Plan

Sequenced, TDD-first build plan for the separate Claude Code session. Read
[`ARCHITECTURE.md`](./ARCHITECTURE.md) and the root [`CLAUDE.md`](../CLAUDE.md) first.

**Guiding rule:** ship one *thin, end-to-end vertical slice* before any breadth. Prove the
IR design against the most mature reference (Strapi v5) first, so "is my IR right?" is never
confused with "is my transpiler right?". The hard PHP path comes second, once the IR is
trustworthy.

Each phase lists **exit criteria** — objective, testable conditions. Do not start a phase
until the prior phase's exit criteria are green.

---

## Phase 0 — Workspace foundation

**Goal:** an empty but correct monorepo skeleton with tooling and CI.

- pnpm workspace; `pnpm-workspace.yaml`; `tsconfig.base.json` with strict mode.
- `apps/`, `packages/`, `vendor/`, `docs/` scaffolding.
- Toolchain: TypeScript (strict), Vitest (or Jest) for unit/golden tests, ESLint + Prettier,
  a commit hook running lint + test.
- CI pipeline: install → lint → typecheck → test, on every package.
- Empty package stubs with `package.json` + `tsconfig.json` for each library in
  ARCHITECTURE §2.

**Exit criteria:** `pnpm -r test` runs (zero tests is fine), `pnpm -r typecheck` passes,
CI is green on a trivial commit.

---

## Phase 1 — IR schema & validator (`ir-schema`, `ir-core`)

**Goal:** the neutral content model exists, is typed, and validates.

- TDD the IR types: content types, fields (full taxonomy), components, relations, options.
- A JSON Schema (or Zod/Valibot schema) that validates an IR document; invalid documents
  produce precise, located errors.
- `ir-core`: construction helpers, normalization, invariant checks (e.g. relation targets
  resolve, no duplicate field names, dynamic-zone components exist).
- Capability-descriptor type (per-target) and the capability-gap report type.
- **No expressions, no permissions yet** — pure declarative data.

**Exit criteria:** can construct a valid multi-type IR (with a relation and a component) in
tests; malformed IR fixtures each fail with the expected error; ≥1 invariant test per
invariant.

---

## Phase 2 — First vertical slice: Strapi adapter, one content type (`adapter-kernel`, `adapter-strapi`)

**Goal:** IR → a runnable Strapi v5 project for a single `Article` collection type.

- `adapter-kernel`: the generate-adapter contract, the marker/manifest system, generated-vs-
  protected region rules, codegen utilities (deterministic file emission).
- `adapter-strapi` (generate): emit Strapi v5 `schema.json` (correct attribute shapes,
  relation UID format, options) plus the minimal project scaffolding to boot.
- Golden-file tests: `Article` IR fixture → exact expected `schema.json`.
- Smoke test: generated project installs and boots; the content type appears.

**Exit criteria:** from an `Article` IR fixture, `camis generate --target strapi` produces a
project that boots and exposes the type; golden files match byte-for-byte; regen is
idempotent (second run produces no diff).

---

## Phase 3 — Strapi import (declarative round-trip)

**Goal:** Strapi `schema.json` → IR, proving target→IR→target.

- `adapter-strapi` (import): parse a Strapi `schema.json` into validated IR.
- Round-trip property test: `import(generate(ir))` ≅ `ir` (normalized equality) for the
  supported feature subset.

**Exit criteria:** round-trip test green for content types, fields, relations, components;
unsupported constructs are reported, not silently dropped.

---

## Phase 4 — Ring 1 expression layer (`expr`, `expr-ts`, `expr-php-emit`)

**Goal:** one grammar, two semantically-identical outputs, locked by conformance vectors.

- `expr`: grammar, AST, **written semantics spec**, and the canonical **test-vector file**
  (`expression + data → expected output`). Cover truthiness, null, numeric coercion, the
  pure-function catalog, and every operator.
- `expr-ts`: TS runtime evaluator **and** TS emitter; runs all vectors.
- `expr-php-emit`: emits PHP source for an expression; emitted PHP runs all vectors (requires
  PHP in CI for this package's test job).
- Wire expressions into the IR: validation rules, conditional visibility, computed fields
  (declarative attachment points only — no target wiring yet).

**Exit criteria:** 100% of conformance vectors pass in **both** the TS evaluator and the
emitted PHP; a deliberately divergent change to one runtime fails CI; purity/totality guard
rejects a loop/side-effect test case.

---

## Phase 5 — Permissions (`permissions`) + Strapi permission emission

**Goal:** the superset permission model and its first down-projection.

- `permissions`: neutral model (roles → per-type actions → optional field rules → optional
  condition rules), built on Ring-1 predicates.
- Strapi adapter: emit roles/permissions including field-level and condition rules natively.
- Capability-gap report wired in.

**Exit criteria:** an IR with a role carrying a field-level rule and a condition rule
generates correct Strapi permissions; gap report is empty for Strapi on this fixture.

---

## Phase 6 — Second target: Laravel 12 + Filament (`adapter-filament`)

**Goal:** prove the cross-language path end-to-end — the project's hardest, highest-value slice.

- Generate a Laravel 12 + Filament app: content types → Filament Resources; fields → Filament
  form/table schema; relations → Eloquent relationships + migrations.
- Database: Laravel's DB abstraction; env-driven `sqlite | mysql | pgsql` with **no code
  change** between environments. Verify all three in tests/CI.
- Permissions: compile to **`spatie/laravel-permission`** (roles + permission keys) **plus**
  generated **Laravel Policies** whose method bodies come from Ring-1 → PHP (field-level &
  condition rules). **Shield is optional** admin sugar, emitted behind a flag — never the
  compile target.
- Composer owned inside the app; pnpm script wrappers (`pnpm --filter <app> run …`).
- Golden tests for emitted PHP; smoke test that the app migrates and boots on each DB.

**Exit criteria:** `Article` IR + a role with a condition rule generates a Filament app that
boots on sqlite/mysql/pgsql, enforces the Spatie permissions, and enforces the condition via
a generated Policy whose logic matches the Ring-1 conformance result; capability-gap report
flags anything Spatie can't express.

---

## Phase 7 — Ring 2 hook contract

**Goal:** the typed escape hatch for real behavior, in both languages.

- Define named hook/extension points in the IR (typed input/output shapes).
- Adapters emit the typed contract surface (PHP interface / TS type) into a **protected**
  directory and register invocation sites in generated regions.
- Reference hook implemented by hand in both a Strapi and a Filament app to prove the contract.

**Exit criteria:** a sample hook (e.g. "on publish, transform a field") compiles its contract
into both targets; hand-written implementations run; regen preserves the protected
implementation untouched.

---

## Phase 8 — Third target: Express + Drizzle + React admin (`adapter-express`)

**Goal:** validate IR neutrality against a from-scratch, no-framework target.

- Generate Express + Drizzle schema/migrations + a React admin dashboard from the IR.
- Reuse `expr-ts` directly for Ring-1 logic (same-language, no emission needed).
- Permissions down-projected to this target's model; gap report wired.

**Exit criteria:** `Article` IR generates a booting Express+Drizzle API + React admin on
each DB; round-trip and permission tests green; gaps reported.

---

## Phase 9 — AI layers (`ai-authoring`, `ai-runtime-spec`)

**Goal:** AI as a validated IR producer (authoring) and a native IR primitive (runtime).

- `ai-authoring`: NL → IR mutations validated against `ir-schema`; invalid proposals are
  rejected/repaired, never written. (Uses the Anthropic API; keys handled by the environment,
  never embedded.)
- `ai-runtime-spec`: neutral "AI field" / "AI action" IR primitives; each existing adapter
  emits target-specific wiring.

**Exit criteria:** an NL prompt produces a valid IR mutation that round-trips through
validation; an IR with an AI field generates working wiring in ≥2 targets.

---

## Phase 10 — CLI & DX polish (`cli`)

**Goal:** one ergonomic entry point.

- `camis validate | import | generate | build`, target selection via JSON config.
- JSON project config drives "which target(s) to build" per ARCHITECTURE §1.1.
- Clear capability-gap output; helpful errors.

**Exit criteria:** a single JSON config builds a chosen target end-to-end via the CLI; docs
updated; full `pnpm -r test` green.

---

## Phase 11 — Built-in user content type

**Goal:** relations to a target's native user model are representable in the IR.

- IR: optional `builtin: "user"` marker on a content type.
- Strapi import: `plugin::users-permissions.user` relation targets map to a synthesized
  builtin `User` type; other `plugin::` targets become downgrade gaps, not dangling names.
- Strapi generate: round-trips the marker (emits the plugin UID, no schema files for it).
- Filament: builtin user maps to the stock `App\Models\User` / `users` table; no files emitted.
- Express: no change — materializing the builtin as a regular `users` table is correct there.

**Exit criteria:** a real Strapi project with owner/creator relations to the plugin user
(e.g. OYL) imports cleanly and generates on all three targets; round-trip test green.

## Phase 12 — Component fields on relational targets (Filament, Express)

**Goal:** `component` fields stop being capability gaps on the relational targets.

- Non-repeatable component → prefixed embedded columns on the parent table (recursive).
- Repeatable component (any depth) → child table + FK + relation + Filament `Repeater` /
  Drizzle relations.
- Relations inside components remain downgrade gaps (bounded scope).

**Exit criteria:** OYL's `finance.money`, `nutrition.nutrition-facts` (nested + repeatable
`additional`), and `activity.quantity` fixtures generate on both targets; goldens + idempotent
regen; zero component gaps for the OYL corpus.

## Phase 13 — Roles reach the CLI; ownership predicates

**Goal:** `camis build` can emit permission code; record-ownership rules are expressible.

- Project config gains optional `roles` path (validated via `validateBundle`); CLI passes
  roles through instead of hardcoding `[]`.
- Policy/enforce record data exposes relation FKs (`record.<name>Id`) so Ring-1 conditions
  can express `record.ownerId == user.id` on both PHP and Express backends.

**Exit criteria:** a roles file + config produces Spatie seeder, policies, and Express
enforcement via the CLI; denied-path tests cover an ownership condition on both targets.

## Phase 14 — Scaffold & deploy ergonomics

**Goal:** one command from IR to a deployable Laravel app.

- `camis scaffold filament <dir>`: composer create-project + filament install + Spatie
  install + `HasRoles` patch, then overlay (testable via an injected exec).
- Filament target emits `.env.example` + `DEPLOY.md` (shared-hosting path documented).
- CLI bin runs under plain `node` via a tsx-registering wrapper.

**Exit criteria:** scaffold + build + migrate boots a Filament panel from a fresh checkout;
CLI invocable without pnpm dlx.

## Phase 15 — Laravel sync API

**Goal:** the Filament target can serve as a headless backend, not only an admin panel.

- Generated JSON API: routes + controllers per content type (index/show/store/update/destroy).
- IR `options.upsertBy: <uniqueField>` → store() upserts on that field.
- Protected seam: generated `routes/api.php` requires a seed-mode `routes/api-custom.php`
  for bespoke endpoints (e.g. an OYL `/api/bootstrap`).

**Exit criteria:** generated API passes a CRUD + upsert round-trip test; custom-route seam
survives regeneration; policies enforced on API paths when roles are configured.

## Phase 16 — Strapi-compatible API style (`adapter-filament`, `cli`, `permissions`)

**Goal:** a generated Laravel app can replace a Strapi backend for an existing Strapi client
without any per-content-type hand code. Driver: OYL's `apps/camis-php-oyl`; design spec in
the oyl repo at `docs/superpowers/specs/2026-09-08-camis-php-oyl-design.md`.

- Filament target option `apiStyle: "strapi"` (default `laravel` keeps current output
  byte-identical): `{ data }` envelope, Strapi error shape, camelCase serializers that
  re-nest components (inverse of Phase 12 flattening), nulls omitted, numeric casts.
- Route key = `options.upsertBy`; `PUT /:key` upserts within scope, 404 across owners.
  `camis import strapi --upsert-by <field>` sets it on every type with that unique field.
- Route paths are kebab-case `names.plural` (`/activity-sessions`), not table names.
- Controllers emitted as generated base + seed-mode subclass (`Api\Generated\X` /
  `Api\X`) so request-level overrides survive regeneration.
- Ring 1 → Eloquent `where` emitter for the `eq/and/or` subset (`ne`/`not` excluded: SQL
  three-valued logic diverges from Ring 1 on NULL columns), joined to the conformance suite
  (evaluator vs SQL against SQLite); out-of-subset predicates fall back to fetch-then-filter
  and report a downgrade gap. Lists query through the scope.
- Grants gain explicit `assign: { <relation>: "user.id" }` for create-time FK fill; roles
  file gains top-level `defaultRole`.
- Sanctum auth routes mirroring Strapi (`/auth/local`, `/auth/local/register`, `/users/me`),
  `username` column migration, `/api/_health` (under Laravel's API prefix; e2e polls it).
- Project config `protected: <dir>` mirrored into `out` after generation.

**Exit criteria:** OYL fixture generates with zero error gaps; PHP round-trip test
(register → login → CRUD/upsert → cross-owner 404) green; existing goldens unchanged when
`apiStyle` is absent.

## Phase 17 — Strapi storage layout (`ir-schema`, `adapter-strapi` import, `adapter-filament`, `cli`)

**Goal:** a strapi-style generated Laravel app can run on the database a Strapi 5 app created and
still uses, so both backends are interchangeable at the storage and session level, not just the
wire protocol. Driver: OYL; spec in the oyl repo at
`docs/superpowers/specs/2026-09-08-strapi-storage-layout-design.md`.

- IR: `Component.names?: { collection, group }`, filled by the Strapi importer from the component
  file's `collectionName` and folder; adapters derive Strapi's `component_type` from it.
- Filament target option `storageLayout: "strapi"` (requires `apiStyle: "strapi"`): models map
  onto Strapi's tables — owning relations through `_lnk` tables (with `_ord` only when the IR
  relation has an inverse), components through `_cmps` links and component tables (nested and
  repeatable), `document_id` (cuid2) + `published_at` on create, a `StrapiDateTime` cast
  (millisecond integers on sqlite, native timestamps elsewhere), uniqueness enforced in code
  (Strapi has no unique indexes), and the owned `User` model on `up_users` with roles read from
  `up_users_role_lnk`.
- Auth: Strapi-compatible HS256 JWTs (`{ id }`, 30d, shared `JWT_SECRET`) replace Sanctum;
  register/login mirror Strapi's `provider`/`confirmed`/`blocked` semantics and 400 messages.
- Emission: no content migrations, no Filament resources, no Spatie (downgrade gaps); a
  regenerated `camis:strapi-schema-check` artisan command; scaffold `--storage strapi`.
- Ring 1 → SQL: `record.<relation>Id == user.id` renders as `whereExists` on the link table.

**Exit criteria:** existing goldens byte-identical without the option, with two deliberate
exceptions — the cross-check found the Phase 16 wire forms diverging from Strapi's, and both were
corrected rather than papered over: a datetime is now `toIso8601ZuluString('millisecond')`
(`2026-09-08T10:00:00.000Z`, as Strapi and JavaScript send it) where Carbon's `toJSON()` emitted six
fractional digits, and a `bigInteger` is now a JSON string (`"1250"`) where it was a JSON number.
Both apply to `apiStyle: "strapi"` on either storage layout, so an existing Phase 16 deployment sees
a wire-contract change; every other golden is byte-identical. A gated CI job generates a Strapi
project from a fixture IR (with nested + repeatable components), boots it to create a SQLite
database, writes rows and mints a token through Strapi, then boots the PHP app on the same file and
proves reads/writes and tokens interoperate in both directions. This job
(`strapi-storage-crosscheck`, `pnpm --filter @camis/cli crosscheck`) is the phase gate; it passed
locally on 2026-09-09 (`CROSSCHECK OK`). The CI workflow has not yet run on GitHub — nothing has
been pushed.

## Phase 18 — New-project generator (`cli`, `adapter-strapi` import)

**Goal:** one command creates a camis project from scratch, the way `create-strapi-app` creates a
Strapi project, so a team never has to hand-write the first IR and config.

- `camis new <dir>`: writes `camis.json`, `roles.json` (Strapi's `public` + `authenticated`,
  `authenticated` the default), `camis.config.json` (targets under `generated/<target>`, named
  after the directory), `protected/`, `.gitignore`, README; scaffolds a filament host app; builds.
- Content from a template (`vanilla` empty, `example` = create-strapi-app's blog minus its
  dynamic zones) or `--from-strapi <dir>` via the existing declarative importer.
- Importer fixes found by importing upstream's own example: media `allowedTypes` map between
  Strapi's plural kinds and the IR's singular in both directions, and `camis import` prints the
  attributes it drops instead of discarding them silently.

**Exit criteria:** `camis new blog --template example --targets strapi,express` writes a project
whose IR and roles validate together and builds both targets; a second `camis build` inside the
project regenerates byte-identical output; the generated Strapi schema carries Strapi's plural media
kinds, and the importer maps them back to the IR's.

## Strapi feature parity on the Filament target (Phases 19–30)

**Goal:** a project migrated off strapi-php onto camis's Filament target (`apiStyle: "strapi"`,
laravel storage layout — what `camis new` generates) keeps every Strapi feature strapi-php gives
it, while staying deployable on plain shared hosting. strapi-php is the feature checklist
(its README table and `parity.json`); upstream's `tests/api` suite, as strapi-php runs it, is the
behavioural oracle for the wire format.

**Shared-hosting guardrails (every phase, enforced in review and by the boot CI job):**

- PHP-FPM / LSAPI only: nothing may require a long-running process (no queue worker, no
  websocket server, no Octane/FrankenPHP). Work that Strapi does in the background (webhooks,
  image formats, emails) runs inline or after the response (`dispatchAfterResponse`), with
  `QUEUE_CONNECTION=sync` the supported default.
- Cron is optional: the scheduler (`schedule:run`) may add conveniences, never correctness.
- No Node at deploy or at runtime. Filament's assets are prebuilt; nothing new may add an npm step.
- No PHP extension beyond Laravel's defaults; `gd` is optional (image formats degrade to the
  original file without it, and the gap is reported).
- Per-request cost stays Laravel's: generated code must survive `config:cache`, `route:cache`,
  `view:cache`, `event:cache`, `filament:optimize` and `composer --classmap-authoritative`, and
  runtime helpers are plain classes, not service-provider boot work.
- SQLite is the default database; MySQL and Postgres by env var only.

| Phase | Strapi feature (strapi-php package) | Notes |
| --- | --- | --- |
| 19 | REST query core: `documentId`, `filters`, `sort`, `pagination`, `fields`, `meta`, error envelope (`strapi/utils`, `core-api`) | below |
| 20 | Relations on the wire and `populate` (components, relations, media unpopulated by default, as in Strapi 5); `connect`/`disconnect`/`set` writes | changes today's always-nested components |
| 21 | Draft & Publish: Strapi 5's two-row document model, `status=draft\|published`, publish/unpublish/discard in Filament (`core` document service) | below |
| 22 | Internationalization: IR `localized` content types and fields, `locale` param, locales settings, Filament locale switcher (`strapi/i18n`) | IR change |
| 23 | Media library and Upload API: Strapi's `files` shape, `/api/upload`, formats via GD, local disk default, S3 and Cloudinary through Laravel filesystems (`strapi/upload`) | |
| 24 | Users & Permissions completion: forgot/reset/change password, email confirmation, refresh sessions, OAuth providers, blocked users, roles × actions matrix editor (`plugin-users-permissions`) | |
| 25 | API tokens (read-only, full-access, custom; salted hashes; expiry; `lastUsedAt`) (`strapi/admin`) | transfer tokens move to 29 |
| 26 | Webhooks and lifecycle events (`entry.*`, `media.*`), sent after the response (`strapi/admin`, `core`) | no worker |
| 27 | Dynamic zones on relational targets, plus the importer gaps that block strapi-php projects (snake_case attribute names, morph relations) | see `docs/` import limits |
| 28 | GraphQL (opt-in, `webonyx/graphql-php` like strapi-php; same schema naming as Strapi's plugin) (`plugin-graphql`) | |
| 29 | OpenAPI document + Swagger UI, data export/import archives compatible with Strapi's, and the transfer tokens that guard them (`strapi/openapi`, `plugin-documentation`, `strapi/data-transfer`) | |
| 30 | Strapi-like admin in Filament: Content Manager navigation, Settings area, Strapi wording | Filament stays the admin (owner's call, 2026-10-16); no Strapi React bundle |

Not planned: content-releases, review-workflows, content history, audit logs, preview (Enterprise,
strapi-php does not port them either; Steve confirmed Content Releases stays out on 2026-11-09). The Content-Type Builder stays the camis CLI and AI
authoring: the IR is the source of truth and generation is one-way, so a runtime schema editor
would need Node and codegen on the server.

## Phase 19 — Strapi REST query core (`adapter-filament`, `cli`)

**Goal:** a Strapi 5 client's list and detail requests behave the same against the generated app
as against strapi-php, on the laravel storage layout.

- Every content type gets a `document_id` column (cuid2, 24 chars, unique, filled on create by a
  generated `HasDocumentId` trait, including from Filament), serialized as `documentId`; it is the
  route key unless `options.upsertBy` names another field.
- A generated runtime, `App\Support\StrapiQuery`, ports strapi-php's query semantics: `filters`
  with every attribute operator (`$eq` … `$notContainsi`, `$null`, `$notNull`, `$in`, `$notIn`,
  `$between`, `$not`) and the logical `$and`/`$or`/`$not`, over top-level scalars, embedded
  component scalars and repeatable components (`whereHas`); value casting per field type;
  `sort` (string, list, object forms; default `id` order); `pagination` (page/pageSize and
  start/limit, `withCount`, defaults 25 / no max, `limit=-1`, the mixed-form error); `fields`.
  Unknown keys are 400 `ValidationError`s worded as Strapi's (`Invalid key x`).
- Every response carries `meta` (`{ pagination }` on lists, `{}` otherwise); every error carries
  Strapi's full envelope `{ data: null, error: { status, name, message, details } }`.
- Each serializer exports its wire-key → column map (`FIELDS`), the runtime's only per-type input.

**Exit criteria:** a canonical vector file (query string → expected ids and `meta`) runs against
the booted app in the `strapi-api` boot job and passes; goldens change only where this phase says
(new column, `documentId`, `meta`, error envelope); regeneration is idempotent.

Found while proving the guardrails: `routes/api.php` prepended `StrapiErrors` to the `api` group at
route-file load, which `route:cache` skips, so a cached app 500'd unauthenticated requests.
`camis scaffold` now adds the same line to `bootstrap/app.php`, and the boot job serves the app
with config, route, event and view caches on.

**Status (2026-10-16):** the 72 vector checks pass against strapi-php and against a Laravel 12 +
Filament v5 app (SQLite, all caches on); the existing smoke passes unchanged.

Known gaps left for later phases: the strapi storage layout keeps its own query path (no
`filters`/`sort`/`pagination` yet); nulls are still omitted from the wire (a Phase 16 choice that
diverges from Strapi; closed in Phase 31); a secured list post-filters each page through the
policy when the read condition has no SQL form, so its `total` can overcount.

---

## Phase 20 — Relations on the wire and `populate` (`adapter-filament`, `cli`)

**Goal:** a Strapi 5 client reads and writes relations and components the same way against the
generated app as against strapi-php, on the laravel storage layout.

- Components and relations are left off the wire unless `populate` names them: `*`, a comma list,
  a list (with dotted nesting, `books.genres`), or an object whose entries take `fields`,
  `filters`, `sort`, a nested `populate` and `count`. Unknown keys are Strapi's 400s.
- Relations appear from both sides (an inverse such as `Author.books` too), as their target's wire
  object; a to-many in link order (Phase 31). A relation to the users-permissions user is one too
  (Phase 31).
- A generated runtime, `App\Support\StrapiPopulate`, eager-loads each populated relation once per
  level for the whole page, so a list costs one query per populated relation, not one per row.
- Reads of a target go through its read grant (`viewAny`), its `forUser` scope and its `view`
  policy; a relation the caller cannot read is dropped from `populate`, and is an invalid key in
  `filters` and in a write, as on Strapi.
- `filters` reach relations (`filters[author][name][$eq]`, ids, `$null`/`$notNull`); `sort` takes a
  related field (`author.name:desc`) through a correlated subquery.
- `App\Support\StrapiRelations` takes Strapi's relation input on create and update — a documentId,
  an id, an object holding one, a list, `{ connect, disconnect, set }` — on either side of a
  relation, resolving every reference within the caller's view before writing anything.
- `alwaysPopulateComponents` on a Filament target (or `CAMIS_REST_ALWAYS_POPULATE_COMPONENTS`) keeps
  sending components without `populate`, for clients written against camis before this phase.

**Exit criteria:** `populate-vectors.json`, whose expected outcomes are recorded from strapi-php
(`strapi-populate-vectors.mjs --record`), passes against the booted app in the `strapi-api` boot
job, which now runs on SQLite, MySQL and Postgres; the REST vectors and the smoke still pass.

**Status (2026-10-17):** the 50 populate checks and the 72 REST checks pass against a Laravel 12 +
Filament v5 app on SQLite and Postgres with all caches on. A StrapiError is no longer logged: the
vectors showed every client 400 landing in `laravel.log`.

Known gaps: `connect` positions are accepted but not kept, and to-many relations list in id order
where Strapi keeps link order (the pivot has no order column; closed in Phase 31); `populate` inside a relation ignores
`pagination`; a component nested in a component comes with its parent rather than needing its own
`populate`; relations to the built-in user cannot be populated (no user serializer yet, Phase 24;
closed in Phase 31);
the strapi storage layout still always sends components; relation filters and sort trust the
target's `forUser` scope, so a read condition with no SQL form (the Phase 19 overcount gap) can be
probed through them.

## Phase 21 — Draft & Publish (`adapter-filament`)

**Goal:** a `draftPublish` content type behaves over REST as on Strapi 5, and the Filament admin
edits drafts and publishes them, on the laravel storage layout with the Strapi API style.

- Strapi 5's document model: every document has a draft row, which every write goes through, and
  once published a second row with `published_at` set; the two share `document_id` (indexed, no
  longer unique for these types). `App\Support\StrapiDocuments` publishes by copying the draft
  over the published row (columns, repeatable components, the links the type holds), and
  unpublishes, discards and deletes.
- REST: reads show the published version unless `status=draft`; create and update write the draft
  and publish it unless `status=draft`, behind the `publish` grant and inside the same transaction
  (a denied publish writes nothing); delete removes both versions.
- Links: between two versioned types, and from a versioned type to a plain one, each version holds
  its own, and a published version links only to targets that were published when it was (a later
  publish of the target shows on the next publish). A plain type's link to a versioned one holds
  the target's draft and is shown as its published version; a plain target's link to a versioned
  type is reached from the published version through its draft. Relation input names either
  version and links the draft.
- Admin: the resource lists one row per document (its draft) with a Draft / Published / Modified
  badge; the edit page publishes (saving first), unpublishes and discards changes, each behind its
  grant; relation pickers offer drafts.
- Gaps reported, not dropped: the Laravel API style keeps one row per record; `upsertBy` or an own
  `publishedAt` field disables draft and publish for the type; a unique field is not enforced by the
  database (a draft and its published version share the value).
- An `onPublish` hook also runs when a document's published version is first created.

**Exit criteria:** `draft-publish-vectors.json`, recorded from strapi-php, passes in the
`strapi-api` boot job on SQLite, MySQL and Postgres, with `strapi-publish-grant.sh` (the denied
paths) and the admin's `DraftAdminTest`; the populate and REST vectors and the smoke still pass.

**Status (2026-10-17):** the 24 Draft & Publish checks, the 50 populate checks, the 72 REST checks,
the publish-grant checks and the admin test pass on SQLite and Postgres with all caches on.

Known gaps: relation `filters` and `sort` read the stored link, so they do not follow the two
projections above (a plain type filtering on a versioned target matches its draft); unpublish and
discard are admin-only (Strapi's REST API has neither); Modified compares second-resolution
timestamps, so an edit in the same second as the publish reads as Published; a required foreign
key to a versioned type blocks unpublishing a target it links; the strapi storage layout keeps
reporting draft and publish as a gap.

## Phase 22 — Internationalization (`ir-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

**Goal:** a `localized` content type behaves over REST as on Strapi 5 with its i18n plugin, and
the Filament admin lists, edits and translates one locale at a time, on the laravel storage layout
with the Strapi API style.

- IR: `options.localized` on a content type and `localized: false` on a field that every locale
  shares (fields are localized by default, as in Strapi). A field that sets `localized` on a type
  that is not localized is a validation error. The Strapi adapter emits and imports
  `pluginOptions.i18n`; the Express adapter reports it as a gap.
- Each locale of a document is a row sharing `document_id` (indexed, no longer unique), with a
  `locale` column. Locales live in `i18n_locales`, seeded with the configured default
  (`CAMIS_DEFAULT_LOCALE`, `en`), and are listed by `GET /api/i18n/locales`.
- REST: `locale` narrows reads (the default locale when absent, `*` for all of them, an unknown one
  finds nothing); create writes the requested locale; update in a locale the document lacks creates
  it, copying the shared fields but not the links; a shared field written in one locale is written
  to the document's other locales of the same status; delete removes the requested locale (both
  versions when the type also has Draft & Publish). `localizations` populates the other locales.
- Links: a localized source links a localized target in its own locale; a source without locales
  links the target's default locale and shows it whatever locale is read. Draft & Publish works
  per locale.
- Admin: a Locales resource; a localized type's list shows one locale (the default first) with a
  locale filter and badge; the form picks the locale on create; the edit page translates the
  document into a locale it lacks, behind the create grant; relation pickers offer the record's
  locale (the default one for a type without locales).
- Gaps reported, not dropped: the Laravel API style keeps one row per record; `upsertBy`, a unique
  field and a relation marked `localized: false` cannot be honored per document.

**Exit criteria:** `i18n-vectors.json`, recorded from strapi-php, passes in the `strapi-api` boot
job on SQLite, MySQL and Postgres, with the admin's `LocaleAdminTest`; the earlier vectors, the
admin's `DraftAdminTest` and the smoke still pass.

**Status (2026-10-18):** the 26 i18n checks, the 24 Draft & Publish checks, the 50 populate checks,
the 72 REST checks, both admin tests and the smoke pass on SQLite and Postgres with all caches on.

Known gaps: single types are not ported yet, so none is localized; writing to a locale that is
not in `i18n_locales` is accepted, as strapi-php accepts it (Strapi rejects it); relation
`filters` and `sort` on `localizations` match every locale of the document, the row's own included;
the admin's translate action copies every field of the source locale rather than leaving the
localized ones empty; the strapi storage layout is not run against these vectors.

---

## Phase 23 — Media library and Upload API (`ir-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

**Goal:** media fields and Strapi's Upload API behave over REST as on Strapi 5 with its upload
plugin, and the Filament admin keeps a media library, on the laravel storage layout with the Strapi
API style, with nothing more than PHP-FPM and GD on the host.

- IR: `builtin: "file"` declares the media library as a content type with no fields, once per
  project; nothing may relate to it. Its grants authorize the library. The Strapi adapter maps them
  to the upload plugin's admin and Content API actions (a grant's conditions are a gap there); the
  Express adapter reports the builtin as a gap.
- Files live in Strapi's `files` table and link to entries through `files_related_mph`
  (`related_type`, `related_id`, `field`, `order`), so a media field is no column. A project with
  media fields and no declared file type gets an implicit one.
- REST: `POST /api/upload` (multipart `files` + `fileInfo`, or `ref`/`refId`/`field` to link an
  entry), `POST /api/upload?id=` to edit file info, `GET /api/upload/files` with filters, sort and
  fields, `GET` and `DELETE /api/upload/files/:id`, each with Strapi's bodies and errors. Images get
  Strapi's thumbnail, large, medium and small formats through GD; hashes, urls and kB sizes follow
  Strapi. Entries write media by id or documentId, populate them only when asked, and Draft &
  Publish copies the links on publish.
- Storage: `public/uploads` served at `/uploads` by default, as Strapi's local provider; another
  Laravel disk (S3, …) through `CAMIS_UPLOAD_DISK`; `CAMIS_UPLOAD_SIZE_LIMIT` (Strapi's 200 MB).
- Admin: a Media Library resource that uploads, previews and edits file info; forms pick media
  through a select that can upload in place; both behind the file grants.

**Exit criteria:** `media-vectors.json`, recorded from strapi-php, passes in the `strapi-api` boot
job on SQLite, MySQL and Postgres, with the admin's `MediaAdminTest`; the earlier vectors, admin
tests and the smoke still pass.

**Status (2026-10-19):** the 24 media checks, the 26 i18n, 24 Draft & Publish, 50 populate and 72
REST checks, the three admin tests and the smoke pass on SQLite and Postgres with all caches on.

Known gaps: originals are stored as uploaded, not re-encoded as sharp does, and an animated GIF's
formats keep only its first frame; repeated `files` form keys need the `files[]` spelling (PHP keeps
only the last one otherwise); `findOne`
ignores `fields` and the file list ignores pagination, as strapi-php does; the admin's picker does
not keep the order of a multiple media field; the Laravel API style keeps media as path columns and
the strapi storage layout is not run against these vectors.

**Folders and `allowedTypes` (2026-10-29).** The media library keeps Strapi's folders:
`upload_folders` (name, `path_id`, `path` such as `/1/2`, parent) and each file's folder beside its
`folder_path`, added by their own migration so a deployed project gains them on `migrate`. Content
API uploads land in "API Uploads" (made on first use, "API Uploads (1)" beside a folder of that name,
remembered by id as Strapi's core store does); the API never shows a file's folder, as Strapi keeps
it private. The admin lists folders under the Media Library, makes, renames and moves them with
Strapi's checks (no slashes, no surrounding spaces, unique among siblings, not inside itself),
deletes one with every folder and file below it, filters files by folder and moves them in bulk;
folders are behind the file grants. `strapi:export` writes folders, their `parent` and each file's
`folder` links and `plugin_upload_api-folder`; `strapi:import` restores them, so the transfer
compare no longer skips folders. A media field's `allowedTypes` narrows what the admin's picker
lists, takes and uploads, as Strapi's admin does; Strapi's Content API takes any file into any media
field, and so does camis's. `FoldersTest` checks these in the boot job.

---

## Phase 24 — Users & Permissions, part 1: accounts (`adapter-strapi`, `adapter-filament`)

**Goal:** the account routes of Strapi 5's users-permissions plugin behave over REST as on Strapi,
on the laravel storage layout with the Strapi API style, and the Filament admin manages users and
the plugin's settings. Sessions stay legacy JWTs (Sanctum tokens), Strapi's default.

- The users table gains Strapi's `document_id`, `provider`, `confirmed`, `blocked`,
  `reset_password_token` and `confirmation_token` (accounts made before the migration stay
  confirmed). Users go on the wire as Strapi sanitizes them.
- REST: register and login with Strapi's checks in Strapi's order and its yup messages (closed
  sign-ups, unknown body keys, taken email or username, unconfirmed and blocked accounts);
  `change-password`, `forgot-password`, `reset-password`, `email-confirmation` (a redirect) and
  `send-email-confirmation`, mailing Strapi's templates through Laravel's mailer; a blocked or
  unconfirmed session is refused on every route; `/users` list, count, read, create, update and
  delete behind the builtin user's grants.
- A request without credentials gets Strapi's answer for a public role that is granted nothing,
  403 `ForbiddenError`; a token that does not verify stays a 401.
- Settings: Strapi's advanced settings and email templates have config defaults
  (`CAMIS_ALLOW_REGISTER`, `CAMIS_EMAIL_CONFIRMATION`, …) and a runtime override in
  `strapi_settings`, edited on the admin's Users & Permissions page by whoever may update users.
- Admin: a Users resource (username, email, password, confirmed, blocked, roles) behind the
  builtin user's grants.
- The Strapi adapter maps grants on the builtin user to `plugin::users-permissions.user.*` (it
  emitted `api::user.user.*`, which nothing checks).

**Exit criteria:** `auth-vectors.json`, recorded from strapi-php, passes in the `strapi-api` boot
job on SQLite, MySQL and Postgres, with the admin's `UsersAdminTest`; the earlier vectors, admin
tests and the smoke still pass.

**Status (2026-10-19):** the 60 auth checks, every earlier suite and the smoke pass on SQLite and
Postgres with all caches on; the four admin tests pass.

Known gaps, for part 2: refresh-token sessions (`/auth/refresh`, `logout`, `sessions`), OAuth
providers (`/connect/:provider`), the public role (grants to unauthenticated callers), and `/roles`
and `/permissions`, whose roles live in the IR rather than in an editable matrix. Also: `/users`
ignores pagination and `populate`; a register body takes no extra user fields
(`register.allowedFields`) (both closed in Phase 31); email senders default to Laravel's `mail.from` rather than Strapi's
no-reply address; the strapi storage layout keeps register, login and `/users/me` only (reported).

---

## Phase 24 — Users & Permissions, part 2: the public role, sessions and roles (`permissions`, `adapter-filament`)

**Goal:** callers without a session get the public role's grants, refresh-token sessions work as
in Strapi 5, and the roles routes answer as Strapi's do, on the laravel storage layout with the
Strapi API style.

- The public role: an IR role named `public` (`PUBLIC_ROLE`) applies to callers without a token.
  Policies and scopes take a nullable user; a guest's condition data has no `user.id`, so a
  condition that needs one fails closed. Strapi's public-only routes (login, register, the
  password and confirmation routes, refresh) refuse a session with 403, and its
  authenticated-only routes refuse a guest. Without a `public` role, guests keep the 403 of part 1;
  on other API styles or the strapi storage layout the role is reported as a `publicRole` gap.
- Sessions: `CAMIS_JWT_MANAGEMENT=refresh` (Strapi's `jwtManagement: 'refresh'`) gives each login
  a session in `strapi_sessions` with a rotating refresh token (only its hash is kept) and a
  Sanctum access token that lasts `CAMIS_ACCESS_TOKEN_LIFESPAN` seconds. `/auth/refresh`,
  `/auth/logout`, `/auth/sessions` and `DELETE /auth/sessions/:id` follow Strapi, including the
  httpOnly cookie mode (`CAMIS_SESSIONS_HTTP_ONLY` or the `x-strapi-refresh-cookie` header) and a
  new session after a password change or reset. `legacy-support` stays the default, where the
  session routes answer 404 as Strapi's do. Expired sessions are swept on about one login in
  fifty, so no scheduler is needed.
- Strapi answers a single read without the read grant with 403 (camis answered 404), and sorting
  by an unreadable relation with 400 `Invalid key`; both now match.
- `/users-permissions/roles[/:id]` and `/users-permissions/permissions` answer 403 to every
  caller: roles live in the IR, so no grant opens them, as none of Strapi's shipped roles does.

**Exit criteria:** the 92 checks of `auth-vectors.json` (legacy mode) and the 37 of
`session-vectors.json` (refresh mode), both recorded from strapi-php, pass in the `strapi-api`
boot job on SQLite, MySQL and Postgres; the earlier vectors, admin tests and the smoke still pass.

**Status (2026-10-19):** every suite passes on SQLite and Postgres with all caches on, and the
admin tests pass.

Known gaps: OAuth providers (`/connect/:provider`) come next. Ending a session revokes its access
tokens at once, where Strapi's stateless JWTs live until they expire (stricter, so no vector
checks it). The Filament admin has no role matrix (Phase 30). Null scalars are left off the wire
where Strapi sends them (closed in Phase 31).

---

## Phase 24 — Users & Permissions, part 3: sign-in providers (`adapter-filament`)

**Goal:** Strapi 5's sign-in providers work as on Strapi, on the laravel storage layout with the
Strapi API style, and the Filament admin turns them on and configures them.

- Settings: Strapi's 17 providers (email and 16 OAuth ones) with its defaults, overridden by what
  the admin saves in `strapi_settings` (`users-permissions.grant`), edited in a Providers section
  of the Users & Permissions page. Turning email off refuses `/auth/local` as Strapi does.
- REST: `/connect/:provider` sends the browser to the provider with a state kept in a Laravel
  session (database driver, no cookie beyond the session's); its callback trades the code for
  tokens, keeps them in the session and returns to the front end, which signs in with
  `/auth/:provider/callback`. A `?callback=` must match the configured page's origin and path.
  The account is the one made through that provider for that email, else a new confirmed one with
  the default role and no password; Strapi's errors and their order are kept.
- OAuth 2 for every provider but Twitter, which runs OAuth 1 (HMAC-SHA1); Cognito's id token is
  verified against the provider's JWKS. Each provider's profile check is ported from strapi-php.
- Provider requests go through Laravel's HTTP client, so a shared host needs nothing beyond
  outbound HTTPS.

**Exit criteria:** the 45 checks of `oauth-vectors.json`, recorded from strapi-php against a
stand-in Keycloak, CAS and Cognito served over HTTPS (`fake-oauth-provider.mjs`), pass in the
`strapi-api` boot job on SQLite, MySQL and Postgres, with `ProvidersTest` (the fixed-host
providers through `Http::fake`, Twitter's OAuth 1 and the admin settings); every earlier suite
still passes.

**Status (2026-10-20):** every suite passes on SQLite and Postgres with all caches on, and the
admin tests pass. Recording the vectors found that strapi-php's `fetch` read every status as 0 on
PHP 8.3, which broke its provider sign-in; that is fixed in strapi-php.

Known gaps: providers registered in code (Strapi's `providers-registry.add`) have no hook here,
and the stand-in provider covers the three providers whose host is a setting; the rest are
checked against recorded answers, not a live provider.


## Phase 25 — API tokens (`adapter-filament`)

**Goal:** Strapi 5's content API tokens work as on Strapi, on the laravel storage layout with the
Strapi API style, and the Filament admin makes and manages them.

- A token is read-only, full-access or custom (a list of Strapi actions, `api::book.book.find`),
  with an optional lifespan of 7, 30 or 90 days. Its 256-hex-character key is kept as an
  HMAC-SHA512 hash salted with `API_TOKEN_SALT` (Strapi's own variable; unset, the app key), and
  encrypted with the app key so the admin can show it again. A use is recorded at most hourly.
- Strapi tries a token before a session on every API route: `StrapiApiToken` checks it against
  the route's action, named as Strapi names it from the controller and method that serve it, and
  refuses an expired one with Strapi's "Token expired". A route Strapi does not have (a
  hand-written one in `api-custom.php`) is open to full-access tokens only.
- A token stands in for a role: it decides every grant the request asks for through one
  `Gate::before`, reads every row (no role condition narrows a list), and acts for no user, so
  `/users/me`, change-password and the session routes answer as Strapi does without an account.
  A type reached through a relation, in populate or a filter, needs that type's find.
- The admin's Settings › API Tokens resource makes, edits, shows, regenerates and deletes tokens,
  for whoever may change accounts (`user.update`).

**Exit criteria:** the 48 checks of `token-vectors.json`, recorded from strapi-php, pass in the
`strapi-api` boot job on SQLite, MySQL and Postgres, with `ApiTokensTest` (the admin page,
lifespans, the hourly last use, rows a role condition hides, refresh-mode sessions); every earlier
suite still passes.

**Status (2026-10-21):** every suite passes on SQLite and Postgres with all caches on, and the
admin tests pass.

Known gaps: transfer tokens belong to data transfer (Phase 29). Strapi's admin tokens (`kind:
admin`) open its admin API, which Filament replaces. A token is refused the users-permissions
role routes, as every session is: the roles are the IR's. The Strapi storage layout accepts no
API token (the Strapi instance keeps them), and tokens are not carried over from a Strapi
database.

## Phase 26 — Webhooks (`adapter-filament`)

**Goal:** Strapi 5's webhooks fire as on Strapi, on the laravel storage layout with the Strapi API
style, without a queue worker, and the Filament admin manages them.

- Webhooks live in Strapi's own `strapi_webhooks` table. Every enabled webhook that hears an event
  is POSTed `{ event, createdAt, ...info }` with its own headers over `camis.webhooks.default_headers`
  (Strapi's `server.webhooks.defaultHeaders`), `X-Strapi-Event` and JSON, with a 10 s timeout; an
  error status or a failure is its answer, never the write's.
- Events: `entry.create`, `entry.update` and `entry.delete` from every content type's writes
  (through the API, the admin or any Eloquent save), `entry.publish`, `entry.unpublish` and
  `entry.draft-discard` from the documents (a version's own copy is not an event), and
  `media.create`, `media.update` and `media.delete` from the media library. An entry is sent
  populated as Strapi's deep populate reads it, whoever wrote it; a deletion or an unpublication
  as the row was. A row written twice in a request is one event, and nothing is sent for a
  transaction that rolls back.
- Shared hosting: events are sent once the response has gone (`app()->terminating`, after
  PHP-FPM's `fastcgi_finish_request`), so no queue worker or cron is needed and a slow receiver
  never slows a write.
- Types without draft and publish carry `publishedAt`, the time of their last write, as Strapi
  stamps it.
- The admin's Settings › Webhooks resource makes, edits, enables, triggers (`trigger-test`) and
  deletes webhooks, refusing a url the public internet cannot reach in production, for whoever may
  change accounts (`user.update`) where the project has roles.

**Exit criteria:** the 30 checks of `webhook-vectors.json`, recorded from strapi-php against a local
receiver (`webhook-receiver.mjs`), pass in the `strapi-api` boot job on SQLite, MySQL and Postgres,
with `WebhooksTest` (the admin page and its trigger, the production url check, the admin's own
writes and publication changes, a rolled-back write, default headers); every earlier suite still
passes.

**Status (2026-10-21):** every suite passes on SQLite and Postgres with all caches on, and the
admin tests pass.

Known gaps: user accounts' writes are not events (Strapi sends `entry.create` and `entry.update`
for them). Strapi's `populateRelations: false` setting is not offered. A webhook is sent once,
with no retry, as on Strapi. The Strapi storage layout sends no webhooks (the Strapi instance
keeps them).

---

## Phase 27 — Dynamic zones and the strapi-php importer gaps (`ir-schema`, `adapter-kernel`, `adapter-strapi`, `adapter-filament`)

**Goal:** Strapi 5's dynamic zones work on the laravel storage layout with the Strapi API style, and
a strapi-php project imports without hand edits.

- Each component a zone holds keeps its items in its own child table of the content type
  (`<table>_<zone>_<component>`), with a `position` column holding the item's place in the zone.
  The serializer's `ZONES` names each member by uid; items go on the wire with `__component` and
  `id`, only when populate names the zone.
- Populate as Strapi reads it: `*`, `true` or the zone's name send the items without their own
  components; `[populate]` inside the zone adds them; `[on][uid]` keeps only the components it
  names, each with its own `fields` and `populate`. A zone cannot be filtered, sorted or selected
  (`Invalid key`, with its path).
- Writes: an update without the zone keeps it, one with it replaces it in its new order, `[]`
  clears it. An item naming a component the project lacks is refused with Strapi's message (which
  lists every component); one the zone does not hold is dropped; an item may name the id of one
  the entry holds, which keeps that row, and any other id is refused. Publishing and discarding
  copy the items with the version.
- The admin edits a zone with a Builder, one block per member, over the same rows.
- IR: a field may name the key it goes by on the API (`names.api`), unique among its siblings.
  The Strapi importer camelCases snake_case attributes and keeps their names there, so the
  Filament Strapi API sends and reads `hero_title` over the same `hero_title` column; it imports
  dynamic zones (the Strapi target writes them back), and reports morph relations, a dynamic zone
  inside a component, and a snake_case inverse (which has no field to keep its key) as gaps.

**Exit criteria:** the 21 checks of `dynamic-zone-vectors.json`, recorded from strapi-php, pass in
the `strapi-api` boot job on SQLite, MySQL and Postgres, with `DynamicZonesTest` (the Builder's
writes and reads, its order, publishing, and a caller without the grant refused); every earlier
suite still passes; strapi-php's `examples/getstarted` imports and generates.

**Status (2026-10-21):** every suite passes on SQLite and Postgres with all caches on, and the
admin tests pass. `examples/getstarted` imports with its gaps reported and its generated PHP lints.

Known gaps: a zone's member items are not validated against the component's required fields or
constraints before the write (the database's own constraints apply). A zone member's relations
and repeatable components stay gaps, as in any component on this layout. The Strapi storage layout
still reports dynamic zones. An inverse relation's snake_case name reaches the wire camelCased.

---

## Phase 28 — GraphQL content API (`adapter-kernel`, `cli`, `adapter-filament`)

**Goal:** Strapi 5's GraphQL plugin, opt-in (`graphql: true`), on the laravel storage layout with
the Strapi API style, with the schema Strapi prints for the same content types and the REST API's
grants, conditions, drafts, locales and errors.

- `graphql/schema.graphql` is printed at generation, definition for definition as strapi-php's
  (webonyx's) printer prints it for the same project: `Book`, `BookFiltersInput`, `BookInput`,
  `BookEntityResponseCollection` and `BookRelationResponseCollection`, `Component<Category><Name>`
  types with their filters and inputs, `<Type><Zone>DynamicZone` unions (plus `Error`) and their
  input scalars, `ENUM_<TYPE>_<FIELD>` enumerations, Strapi's scalars, `PaginationArg`,
  `Pagination`, `PublicationStatus`, `DeleteMutationResponse`, and the media library's
  `UploadFile` with its filters. Each type has `book`, `books` and `books_connection`, and
  `createBook`, `updateBook` and `deleteBook`, with `status` and, on a localized type, `locale`.
- `/graphql` (GET and POST, beside `/api`, behind the content API's own credentials) runs each
  root field as the REST action it names, through the generated controller, as the caller: the
  selection set becomes the request's populate, so a list costs what the REST list costs, and a
  relation asked for twice with different arguments is fetched per row for the second ask.
  Filters take Strapi's `$` operators, `status` and `locale` pass through, and a relation's
  pagination and the default page size (10, `camis.graphql`) are Strapi's GraphQL ones.
- A document the caller cannot see is null; errors carry Strapi's codes (`FORBIDDEN`,
  `BAD_USER_INPUT`, `STRAPI_PAGINATION_ERROR`, `GRAPHQL_VALIDATION_FAILED`) with the application
  error under `extensions.error`; a token that does not verify gets the REST 401 body.
- Shared hosting: the parsed schema is kept in `bootstrap/cache/camis-graphql.php` (rebuilt when
  the schema changes) for opcache to serve; `camis scaffold filament --graphql` installs
  `webonyx/graphql-php` and loads `routes/graphql.php` in `withRouting`'s `then:`, so
  `route:cache` keeps it.

**Exit criteria:** the generated schema's types, queries and mutations equal strapi-php's for the
same content types (`graphql-schema.strapi-php.graphql`); the 36 checks of `graphql-vectors.json`,
recorded from strapi-php, pass in the `strapi-api` boot job on SQLite, MySQL and Postgres, with
`GraphqlTest` (a caller without the grant refused and nothing written, a row condition hiding
another caller's rows from queries and mutations, a bad token's 401); every earlier suite still
passes.

**Status (2026-10-21):** every suite passes on SQLite and Postgres with all caches on, and the
PHP tests pass.

**Part 2 — the plugins' own fields and API tokens.** The schema now holds every type, query and
mutation strapi-php's has but `GenericMorph`:

- users-permissions: `login`, `register`, `me`, `forgotPassword`, `resetPassword`,
  `changePassword` and `emailConfirmation` run the REST auth controller (and its throttle, shared
  config); `usersPermissionsUser(s)` and the user mutations run the REST user controller; roles
  are read from the project's roles, with Strapi's names and descriptions for `authenticated` and
  `public`. As in Strapi, no role is granted a read of roles (so `UsersPermissionsUser.role` is
  refused without a token that has one); `UsersPermissionsMe.role` is always the caller's own.
- i18n: `i18NLocale(s)` (Strapi's `listLocales` scope) and `i18NLocales_connection` (its default
  `locale.find` scope, which no role holds).
- upload: `uploadFile(s)`, `updateUploadFile` and `deleteUploadFile` through the upload API.
- API tokens: `StrapiApiToken` lets a token through to `/graphql`, and each action the request
  runs is checked against it, so read-only and custom tokens reach exactly what they would on REST.
- Errors carry Strapi's GraphQL codes: `UnauthorizedError` is `FORBIDDEN` and `NotFoundError` is
  `STRAPI_NOT_FOUND_ERROR`.

Part 2's exit: the 63 checks of `graphql-plugin-vectors.json` (run by `strapi-auth-vectors.mjs`,
whose steps may now be GraphQL ones), recorded from strapi-php, pass on SQLite, MySQL and
Postgres, with `GraphqlTest` adding role mutations refused even to a full-access token, a role's
permissions refused, GraphQL sign-in throttled, and a custom token held to its actions. The REST
user controller now refuses a taken username as Strapi does (it raised a database error).

**Part 3 — publication filters and a file's related entries.** `publicationFilter` (Strapi's eight
cohorts: `never-published`, `has-published-version`, `modified`, `unmodified`, their
document-scoped `-document` forms, `published-without-draft`, `published-with-draft`) and the
deprecated `hasPublishedVersion` (document-scoped) narrow a draft-and-publish type's list and
findOne, over REST and GraphQL, by whether the other version of the document exists (in the same
locale unless document-scoped), comparing `updated_at` for `modified`. Every populated
draft-and-publish level inherits the cohort with the request's status, on REST and GraphQL alike,
as strapi-php does; an unknown value is a `ValidationError` on any type. The Upload API's
`populate=related` (or `*`) lists the entries each file is linked from, every version and link,
with their uid as `__type`, leaving out the types the caller may not read, at one query per linked
type. GraphQL's `UploadFile.related` is the same list as Strapi's `GenericMorph` union.

Part 3's exit: the 35 checks of `publication-filter-vectors.json` and the three new checks of
`media-vectors.json`, recorded from strapi-php, pass on SQLite, MySQL and Postgres. strapi-php
answers GraphQL's `UploadFile.related` with an internal error ("Missing schema in
validateQuery"), so `GraphqlTest` checks it instead, with a caller who may not read every linked
type. camis keeps timestamps to the second, so a draft edited within the second of its publish
reads as `unmodified` (the vectors wait a second between the two).

Known gaps (reported): role mutations (roles are the IR's, as on REST) and
`UsersPermissionsRole.permissions` (the IR's grants are not permission rows). Filters and sort on
a repeatable component are refused. The Strapi storage layout and the laravel API style generate
no GraphQL. A single type is served as a collection, as on REST.

---

## Phase 29 — OpenAPI, data transfer (`adapter-kernel`, `cli`, `adapter-filament`)

**Part 1 — the OpenAPI document and Swagger UI.** With the project option `documentation: true`
(`camis.config.json`), the Strapi API style on laravel storage writes Strapi 5's OpenAPI 3.1
document (`strapi openapi:generate`, `strapi/openapi`) to `public/documentation/openapi.json` and
Swagger UI beside it, so `/documentation` serves both as static files: no PHP, no Node, no
cache to warm. The document is built at generation time from the IR, reproducing the JSON Schema
Strapi's Zod route validators produce: each content type's five core routes with their query
parameters (`fields`, `filters`, `_q`, `pagination`, `sort`, `populate`, plus `locale` and the
draft-and-publish ones where they apply), request bodies and response documents, and the
registered schemas the documents refer to (relation and media targets, components). The
users-permissions, upload and i18n routes carry fixed, hand-written schemas in Strapi; they come
from `openapi-plugins.json`, recorded from strapi-php, and appear only when the project has the
plugin. Swagger UI comes from jsDelivr, pinned and integrity-checked.

Part 1's exit: `openapi.strapi-php.json`, written by strapi-php's `openapi:generate` with the
fixture's types added to its example project, equals ours route for route and schema for schema,
except the routes camis does not serve (the content-type builder, `POST /email`,
`GET /upload/files/page`); the boot job checks that `/documentation` answers and that each of
the 101 documented operations is a registered route. Strapi gives every `publishedAt` a default
that is the moment it ran; the generated document leaves it out (no timestamps in codegen) and
keeps the `required` it implies. `servers` is `/api`, where the routes are, rather than Strapi's
empty URL. The documentation plugin's OpenAPI 3.0 variant (with its admin-only fields) is not
generated.

**Part 2 — importing a Strapi export.** On the same style and layout, `php artisan strapi:import`
takes Strapi's `strapi import` options (`--file`, `--key`, `--force`, `--only`, `--exclude` over
`content`, `files`, `config`) and restores an archive `strapi export` wrote (`.tar`, `.tar.gz`,
`.tar.gz.enc`), so a Strapi project can move onto shared hosting. A generated
`StrapiTransferMap` says, per uid, which column, component columns or child rows each archived
key goes to and which Eloquent relation stores each link, with content types in an order that
sets required foreign keys on insert. The engine deletes the mapped content, inserts every entry
with its documentId and timestamps, resolves links through the archived-id → row-id map (a row
of a type without draft and publish links a draft-and-publish document's draft only, as camis
stores it), attaches media in order, and restores locales, the files' bytes on the upload disk,
users-permissions settings and webhooks. Users are matched by email, keeping their password
hashes, rather than deleted, because the same table holds the admin's accounts; a Strapi role
becomes the camis role of that name, else the default one. Decryption is Strapi's AES-128-ECB
under scrypt(key), with scrypt written out in PHP. The import refuses an archive with a content
type or attribute the project lacks, naming each; types and attributes only the project has stay
empty. All of it runs in one PHP process, with no queue or cron.

Part 2's exit: `transfer/strapi-php-export.tar.gz` and its encrypted twin, written by strapi-php
from `transfer/seed-vectors.json`, import in the boot job; the archive's user signs in with the
password strapi-php hashed, and the reads of `read-vectors.json` (documentIds compared) answer
as strapi-php answers them after importing the same archive. Passes on SQLite and Postgres,
including a second import over the first.

Known gaps: admin data is not imported (Strapi does not export it). Upload folders are imported
since Phase 23's folders (2026-10-29); roles' permissions, tokens and repeatables inside a
component, gaps here at first, are Part 6's.

**Part 3 — exporting to Strapi.** `php artisan strapi:export` takes `strapi export`'s options
(`--file`, `--key`, `--no-encrypt`, `--no-compress`, `--only`, `--exclude`) and writes its archive,
so a camis project can move to Strapi (or strapi-php) generated from the same IR. Strapi's import
compares the archive's schemas with its own strictly, so the build writes Strapi's runtime
schemas for the IR (`resources/strapi/schemas.jsonl`): `@camis/strapi-schema`, lifted out of
`adapter-strapi` so both adapters share the IR → schema mapping, adds what Strapi's loader adds
(system attributes, model keys) and carries the plugins' and admin's schemas recorded from
strapi-php. The engine reads the rows back through `StrapiTransferMap`: entries in Strapi's REST
shape with components inline, links from the declaring side with list positions (a type without
draft and publish links both versions of a draft-and-publish document, as Strapi does), media as
morph links, files with their bytes and metadata under Strapi's local `/uploads`, users with
their hashes, roles with Strapi's default users-permissions actions plus the IR's grants
(`StrapiTransferMap::ACTIONS`), and the users-permissions, locale and webhook settings. The
archive is written as a ustar stream, gzipped and encrypted a megabyte at a time.

Part 3's exit: in the boot job, strapi-php's archive imported and exported again holds the same
entries, links, files and settings (`scripts/strapi-transfer-compare.mjs`), and imports again
with the same reads, plain and encrypted, on SQLite, MySQL and Postgres. strapi-php itself
imports camis's export (checked locally against the oracle) and answers the reads as before.
The export also fixes the import's email templates, which Strapi keeps under `options`.

Known gaps: admin data is not exported, nor the content manager's view settings (upload folders
are, since 2026-10-29). Transfer tokens and `strapi transfer` between live instances (a websocket, which PHP-FPM
cannot hold) are the next parts.

**Part 4 — transfer tokens.** The admin's Settings › Transfer Tokens page makes, lists,
regenerates and deletes Strapi's transfer tokens: push, pull or both, for 7, 30 or 90 days or
unlimited, kept as an HMAC-SHA512 of the key salted with `TRANSFER_TOKEN_SALT` (Strapi's own, so a
project moving off Strapi keeps its tokens' hashes), and shown once, as Strapi shows them.
`strapi transfer`'s runner, `GET /admin/transfer/runner/{push,pull}`, is answered as strapi-php
answers it under FPM: no or an unknown token is 401, an expired one 401 `Token expired`, one
without the scope 403, and a valid one 501, since the runner is a WebSocket. The 501 names the
archive commands that move the same data. The routes live in `routes/transfer.php`, which `camis
scaffold` loads from `bootstrap/app.php`'s routing beside `routes/graphql.php`, so `route:cache`
keeps them.

Part 4's exit: `transfer-token-vectors.json` (12 requests: each scope, a content API token, an
expired, regenerated and revoked token) answers in the boot job as strapi-php answers it, on
SQLite, MySQL and Postgres; `TransferTokensTest.php` covers the admin page, lifespans and the
hourly last use.

Known gap (reported as `remoteDataTransfer`): `strapi transfer --to/--from` itself (Phase 93's
strapi-plugin-camis moves the same archive over plain HTTP). Data moves
as an archive instead, with the commands or, without a shell, with Part 5's page.

**Part 5 — data transfer without a shell.** Settings › Data transfer runs the commands' engines
from the admin. An export is written to `storage/app/private/strapi-transfer` and handed over
through a ten-minute signed link (`/admin/data-transfer/{file}`, in `routes/transfer.php`), so the
web server streams it instead of Livewire holding it in memory, and it is removed once sent. An
import takes an uploaded archive, or one put in that directory by FTP when it is larger than the
host takes in an upload, reports a schema mismatch as the command does, and asks before it
replaces the content.

Part 5's exit: `DataTransferTest.php` in the boot job imports strapi-php's archive uploaded
(encrypted) and picked from the directory, refuses a wrong key without changing anything,
downloads an export through its signed link only, and imports that export again.

**Part 6 — what an archive's import left behind.** Three kinds of data a Strapi project moved in
without (owner's call, 2026-10-29), each against a strapi-php recording:

- *Repeatables inside a component.* A repeatable component in an embedded one is a child table of
  the owning type (Phase 27), and `StrapiTransferMap` now names it under its component, so
  `strapi:import` writes its rows and `strapi:export` nests them back. A repeatable inside a
  repeatable stays the storage gap it is (`nestedRepeatable`).
- *Role permissions.* Roles are the IR's and view-only in the admin, so an import does not write
  them. `camis import strapi <project> --roles-from <archive> [--key …] [--roles-out roles.json]`
  (and `camis new --from-strapi … --roles-from …`) reads an export's users-permissions roles into
  the roles file, the inverse of the actions the Strapi target writes: a grant only where the role
  holds all of its Strapi actions (half of one is reported, not widened), a draft-and-publish type
  written is published too, the builtin user and file types added when granted, and Strapi's
  default role kept. `strapi:import` names each archived role this project lacks, or whose
  permissions differ from its own, as `Not imported:`.
- *API and transfer tokens.* `strapi export` leaves them out, so `php artisan strapi:import-tokens
  --database=<Strapi's database> [--encryption-key=…]` reads Strapi's token tables (SQLite path or
  database URL) and keeps each token's HMAC, type, actions, lifespan and dates; with Strapi's
  salts its clients' keys keep working, and with its `ENCRYPTION_KEY` the admin can show an API
  token's key again. Admin tokens (`kind: admin`) are reported, not made Content API ones.

Part 6's exit: Page gains a `panel` component holding repeatable `items`, the fixture archive is
re-recorded from strapi-php with them, with three roles and with tokens
(`transfer/strapi-php-tokens.sql`), and in the boot job its import names the Editor role, the 18
reads of `read-vectors.json` answer as strapi-php does, the imported tokens answer
`token-import-vectors.json` (10 requests) as strapi-php answers them, and `TokenImportTest.php`
covers the command; the CLI imports the archive's roles in its tests.

---

## Phase 30 — a Strapi-like admin (`adapter-filament`, `expr`)

Filament stays the admin (owner's call, 2026-10-16); on the Strapi API style over Laravel storage it
is laid out as Strapi's.

**Part 1 — the Content Manager, Settings and Roles.** The menu has Strapi's groups, in Strapi's
order (`App\Filament\StrapiNavigation`): the Content Manager's collection types under their
Strapi display names, alphabetically and with the users-permissions User among them, the Media
Library, then Settings as Strapi orders them (API Tokens, Internationalization, Transfer Tokens,
Webhooks, then the Data transfer page, and the Users & Permissions plugin's Roles, Providers, Email
templates and Advanced settings). A list's create button
reads "Create new entry". Settings › Roles lists each role with its description (the IR's, else
Strapi's for `authenticated` and `public`) and user count, and a role's page lays out its
users-permissions actions as Strapi's Roles page does (one section per type, plus `publish` for a
draft-and-publish type), read from the permissions the IR's grants seeded, with the IR's
conditions written out (`formatExpression` in `@camis/expr`), which a checkbox cannot show. The
page changes nothing: roles are the IR's, so a change is made there and rebuilt.

Part 1's exit: `StrapiAdminTest.php` in the boot job checks the menu's groups and order, the
create button, the roles list and a role's actions and conditions, and that the page offers no
create, edit or delete; the earlier admin tests still pass on SQLite, MySQL and Postgres.

The plugin's settings are Strapi's four pages, each saving only its own part of the store.

Known gaps: the default role for new accounts is the IR's, so Advanced settings does not offer it.
An app built before the split keeps a stale `UsersPermissionsSettings.php`, to be deleted.

**Part 2 — single types.** A single type is served as Strapi serves it: `GET`, `PUT` and `DELETE
/api/{singularName}` find, make or update, and delete its one entry, whichever version or locale its
rows hold (the entry is found by any of them, as Strapi's single-type service finds its document).
The first `PUT` makes the entry and needs Strapi's update grant, not create, and a `PUT` without
`data` is refused with Strapi's error. Status and locale parameters work as on a collection's
document. API tokens name its actions find, update and delete, the OpenAPI document lists the three
routes as strapi-php does, and a path with no route answers with Strapi's 404 body. In the admin it
sits under Single Types and opens its one entry (the draft, in the default locale), or its create
form while it has none. A type named as PHP reserves (Strapi's starter `global`) gets a model class
with a `Model` suffix; its table, routes, resource and pages keep the type's name.

Part 2's exit: `single-type-vectors.json` (22 checks, recorded from strapi-php with a draft-and-
publish and a localized single type) passes in the `strapi-api` boot job on SQLite, MySQL and
Postgres, with `StrapiAdminTest.php`'s single-type checks; every earlier suite still passes.

Over GraphQL a single type is Strapi's too: `{singularName}` finds its entry (with the status,
publication and locale arguments, and no `documentId`), `update{Name}` makes or updates it, and
`delete{Name}` deletes it, answering with its `documentId`, or Strapi's not-found error when there
is none. It has no list, no `create{Name}` and no filters, as strapi-php's schema has none;
`graphql-single-type-vectors.json` (21 checks, recorded from strapi-php) runs in the `strapi-api`
boot job.

**Admin permissions follow the grants.** Every content type's policy has a method for each of its
actions, and one no role grants refuses outright: Filament allows an action whose policy method is
missing, so before this an admin could create, edit or delete a type no role may change, where the
API refused it. `StrapiAdminTest.php` checks a user granted only a type's read sees its list but is
offered no create, edit or delete.

## Phase 31 — the gaps Strapi clients see (`adapter-filament`)

The known gaps an API client written for Strapi notices first, closed one part at a time
(owner's call, 2026-10-27).

**Part 1 — nulls.** A REST answer sends every attribute, `null` where it has no value, as Strapi
does: a scalar, a component with no value, a field inside a component that has one, and a dynamic
zone item's fields. The vector scripts keep nulls, and every expected file they compare against
was re-recorded from strapi-php with them (each matches its earlier recording once nulls are
removed).

Part 1's exit: every vector suite in the `strapi-api` boot job passes with nulls compared, on
SQLite, MySQL and Postgres.

**Part 2 — relations to users.** A relation to the users-permissions user is populated, filtered,
sorted, counted and written like any other, and renders as users-permissions renders a user
(`UserSerializer`, over `StrapiUsers::wire`). A caller whose role may not read users gets what
Strapi gives: populate leaves the relation out, a filter or a write naming it is a 400 "Invalid
key", and GraphQL refuses the field (as it now does for any relation whose target the caller may
not read). The user's role is a relation no content grant reaches, so it is never populated. A
relation a grant assigns (`assign: { owner: "user.id" }`) is not read from the body, so the grant
keeps its writes. `user-relation-vectors.json` is recorded from strapi-php with a Review type
added to its project.

Part 2's exit: the user relation vectors pass in the `strapi-api` boot job on all three databases.

**Part 3 — link order.** A to-many relation lists in the order its links were made, from either
side, as Strapi keeps it: each link table (and each foreign key a one-to-many writes) gains
Strapi's order columns (`<target>_ord`, and `<self>_ord` for the other side) in a generated
migration. A `set` keeps the order given; a `connect` appends, or lands where its `position`
(`before`, `after`, `start`, `end`, by documentId or id) puts it, through
`App\Support\StrapiRelationsOrderer`, a port of strapi-php's relations orderer, with its strict
error for a position next to a relation that is not linked. A populate `sort` replaces the order,
and publishing copies the draft's order. Links made by the Filament admin or by a transfer import
have no position yet, so they list after the ordered ones (closed in Part 5).

Part 3's exit: `link-order-vectors.json` (27 checks, recorded from strapi-php) passes in the
`strapi-api` boot job on all three databases.

**Part 4 — register's allowed fields and `/users` queries.** `CAMIS_REGISTER_ALLOWED_FIELDS`
(comma separated) is users-permissions' `register.allowedFields`: register takes those keys too,
stores the ones the user has a column for (`blocked`) and drops the rest, as Strapi does; any
other key is still "Invalid parameters". `/users` takes Strapi's top-level `start` and `limit`
(a limit of -1 or 0 is none) with its messages for bad values; `page` and `pageSize` are checked
but not applied, and `pagination[...]` is ignored, as on Strapi. The list, read and `/users/me`
take `populate`, and the count checks `start` and `limit`. The user's role populates for an API
token that may read roles (`plugin::users-permissions.role.find`), rendered by a new
`RoleSerializer`; a session never reaches it, as no grant gives a role `role.find`. Spatie keeps
only a role's type, so a filter or sort on its `name` or `description` reads the type.

Part 4's exit: `user-query-vectors.json` (43 checks, recorded from strapi-php with
`allowedFields: ['blocked', 'nickname']`) passes in the `strapi-api` boot job on all three
databases.

**Part 5 — link order outside the API.** A link made anywhere but the REST and GraphQL writes
joins the end of its list, as the Strapi admin's relation picker places a link it adds: a model
saved with a new to-one target takes the end of the target's list (`HasLinkOrder`, which reads the
model's `LINK_ORDERS`, foreign key → order column), and a pivot row a BelongsToMany attaches (the
admin's multi-select syncs) takes the end of both sides' lists (`App\Support\StrapiLinkPivot`, the
pivot class every ordered BelongsToMany uses). A write that sets the order itself keeps it.
`strapi:import` writes each link's archived `pos` into its order column (`left.pos` to the
declaring side's list, `right.pos` to the inverse side's), as Strapi's import does, and
`strapi:export` writes positions in link order, numbered from 1 per list.

Part 5's exit: `transfer/link-order-export.tar.gz`, strapi-php's export of links out of id order
(`link-order-seed-vectors.json`), imports and reads back as strapi-php reads it
(`link-order-read-vectors.json`) and exports with the same positions, and `LinkOrderAdminTest.php`
picks genres and an author in the admin between API writes, in the `strapi-api` boot job on all
three databases.

## Phase 32 — the audit's first three gaps (`ir-schema`, `permissions`, `adapter-strapi`, `adapter-kernel`, `adapter-filament`, `adapter-express`, `cli`)

The three gaps the 2026-10-29 Strapi parity audit put first, closed together (owner's call,
2026-10-29).

**Part 1 — private fields and patterns.** A field may be `private`, Strapi's `private: true`: the
Strapi API style leaves it out of every answer (a scalar, a relation, a component and the scalars
inside it), refuses it with Strapi's 400 "Invalid key" in `filters`, `sort` and `fields`, refuses
it in a named `populate` and skips it in `populate=*`, and still writes it. GraphQL leaves it out
of the type and the filters and keeps it in the input type; the OpenAPI document leaves it out.
A target that would answer with a private field (Express, and the Laravel API style) reports a
`privateField` gap. A text-like field or a uid may carry a `pattern`, Strapi's `regex`; the admin
checks it. The API checks no field constraint yet, a pattern among them, so the API accepting a
value that breaks one stays a known gap. The Strapi importer and exporter carry both.

Part 1's exit: `private-field-vectors.json` (20 checks, recorded from strapi-php with
`Review.moderatorNote` and `Review.flaggedBy` private) passes in the `strapi-api` boot job on all
three databases.

**Part 2 — editors.** The admin edits a richText field in Filament's Markdown editor and a json
field as JSON text (`App\Filament\Forms\JsonEditor` over `App\Support\JsonText`, which keeps an
object an object and refuses text that is not JSON). This changes the Laravel API style's admin
too.

**Part 3 — who signs in to the admin.** A role may be `admin: true` (never the public role). The
User model implements Filament's `FilamentUser` through the generated `AdminAccess` trait, which
lets in only a user holding an admin role, and never a blocked one; a project with no roles lets
every signed-in user in. A project whose roles include no admin role lets nobody in and reports an
`adminRole` gap, as an imported Strapi project does (its roles are API roles).
`php artisan camis:admin <email>` makes the first admin, or gives an existing user an admin role.
`camis scaffold` patches the User model; an app scaffolded earlier is patched by hand
(DEPLOY.md).

Part 3's exit: the boot job's admin access step (an Editor made by `camis:admin` gets in, a Reader
and a user without a role do not) and the `strapi-api` job's (a user signed up through the API
does not get in) pass.

## Phase 33 — the inverse's API name (`ir-schema`, `ir-core`, `adapter-strapi`, `strapi-schema`, `adapter-filament`)

The last six REST differences migrating strapi-php's `examples/getstarted` left (PR #34) were one
gap: a relation's inverse goes by the key its declaring side's `inversedBy` names
(`relation_locales`), while the IR's inverse is camelCase like every field name, so camis sent
`relationLocales` and the importer reported an `inverseApiName` gap.

A relation may name the key its inverse goes by on the API (`inverseNames.api`), as a field names
its own (`names.api`); the target's fields may not already go by it. The importer keeps
`inversedBy` there when camelCasing changes it, and reports no gap. The Strapi API style sends,
reads, filters, populates, documents (OpenAPI), types (GraphQL) and transfers the inverse under
that key, over the same Eloquent relation; the Strapi schemas it writes name it in `inversedBy`
and key the synthesized inverse attribute by it, whose `mappedBy` now names the declaring field's
API key too.

Exit: unit tests in each package; getstarted imports with no `inverseApiName` gap and its
`CategorySerializer` keys the inverse `relation_locales`.

## Phase 34 — a repeatable component's files in a transfer (`adapter-filament`)

Since Phase 31's media work a repeatable component's item links its files (a storyboard's frames),
but `strapi:export` and `strapi:import` left them out (the `componentMediaTransfer` gap), so a
migrated project lost them. Strapi links an item's files to the item's own row: the archive's morph
link names the component's uid (`shared.frame`) and the item's archived id, which the entry's data
gives each item. The transfer map names a repeatable's component uid and its media fields;
`strapi:import` remembers each item's row by that id and attaches its files, and `strapi:export`
writes them from the ids it gives the items. Files of a component nested inside an item still
report the gap: Strapi links them to that component's own row, which camis folds into the item's.
`strapi-transfer-compare.mjs` names a component instance by its place in its entry, so links to
one are compared.

Exit: `transfer/component-media-export.tar.gz`, strapi-php's export of storyboards whose frames link
images (`component-media-seed-vectors.json`), imports, exports the same archive, and reads back as
strapi-php reads it after importing it (`component-media-read-vectors.json`), in the `strapi-api`
boot job on all three databases.

## Phase 35 — the Content Manager list (`adapter-filament`)

The audit's P1 found the Strapi-like admin's lists bare: no search, no sort, and no way to delete
an entry at all. A collection type's list now does what Strapi's Content Manager list does: `_q`
searches text fields as substrings and number fields when the search is a number; every field
Strapi sorts (not json, media, richText or blocks) sorts; it starts sorted by the main field (the
first string field, else id). An entry is deleted from its row or its edit page, a draft-and-publish
one with every version of it in its locale (`deleteEntry`), as Strapi deletes a document; selected
entries are deleted, published and unpublished in bulk. Each action is behind its grant, checked
per record: policies gain `deleteAny` and `publishAny`, held by the delete and publish grants, since
Filament offers what a policy has no method for. Duplicating an entry is not built yet.

Exit: unit tests; `ContentManagerListTest.php` in the `strapi-api` boot job, denied paths included.

## Phase 36 — an embedded component's id (`adapter-filament`)

Strapi sends every component with an id; camis sent none for an embedded one, and GraphQL, whose
component types declare `id: ID!`, failed on asking for it. An embedded component is columns of the
row holding it (the entry, or a repeatable or zone item), so its id is that row's: unique within the
type, different per version and locale, as Strapi's component rows are. The id alone does not make
an unset component a value (it stays null). Narrowing a component's fields in a populate keeps its
id, repeatable items' included, since Strapi always selects it. A write that sends the id back is
accepted, the id ignored. Ids are not compared against strapi-php: the vectors drop every id.

Exit: unit tests; `ComponentIdTest.php` (REST, populate fields, a write back, GraphQL) in the
`strapi-api` boot job.

## Phase 37 — an embedded component's files (`adapter-filament`)

A media field inside an embedded component was a path column (the `componentMedia` gap), though
Strapi starters put one in nearly every project (`shared.seo`'s `metaImage`). Strapi links such a
file to the component's own row; here the component is columns of the entry's row, so the entry
links it, with the field's path as the link row's `field` (`seo.metaImage`) and a relation named
after the path (`seoMetaImage`). It is sent inside its component only when the component's own
populate names it (narrowed by its `fields`), written with the component (a component sent
without its id replaces the file too; one sent with its id keeps what it leaves out), filtered
through (`filters[seo][metaImage][name]`), copied on publish, picked in the admin's form, typed
as `UploadFile` in GraphQL, and carried by `strapi:import`/`strapi:export` as Strapi archives it:
a morph link to the component's uid and the id the entry's data gives the component. A media
field in a dynamic zone's item is still a path column (`componentMedia`, Phase 38).

Exit: media vectors and `component-media-export.tar.gz` re-recorded from strapi-php with the
fixture's `Storyboard.seo`; MediaAdminTest picks an seo image.

---

## Phase 38 — a dynamic zone item's files (`adapter-filament`)

The last media field kept as a path column (`componentMedia`): one inside a dynamic zone's item.
Each member component's items are rows of their own table, so an item links its files from its
own row, as a repeatable component's item does. Its media fields are listed in the serializer's
`ZONES` beside its relation, so a write resolves an item's file references with the entry's links
(a missing file refuses the whole write), an item kept by its id keeps a file it leaves out, and
populate narrows a file by its `fields` whether the zone is populated whole or through `on`. The
items are deleted one by one, so their links go with them, and publishing copies each item's
files. In the admin the zone's Builder picks a file by id (`MediaPicker::ids`), which
`StrapiZones` links once the item is written. `strapi:import`/`strapi:export` carry the files as
Strapi archives them: a morph link to the member's uid and the item's id.

Exit: media vectors (Landing's zone now holds `shared.frame`) and `component-media-export.tar.gz`
re-recorded from strapi-php; DynamicZonesTest picks, keeps and publishes an item's image.

---

## Phase 39 — Strapi's Home and settings pages (`adapter-filament`)

The audit's P1 found three Settings pages and the Home Strapi's admin has missing. Filament's
dashboard now carries Strapi's homepage widgets: Entries (each document the user may read counted
once as draft, modified or published, by Strapi's own SQL), Project statistics (assets,
content-types, component categories, locales, admins, webhooks, API tokens, as Strapi counts them),
and Last edited and Last published entries (four each, newest first, with their status and a link to
the draft). They read only the types whose read grant the user holds (`StrapiHomepage`). Settings
gains Overview (the application's Laravel, Filament and PHP versions, database and environment,
where Strapi shows its own and Node's), Media Library and Email, in Strapi's places.

Media Library edits Strapi's upload settings in the store (`upload.settings`, Strapi's defaults):
with responsive formats off an upload keeps only its thumbnail; size optimization re-encodes an
image (quality 80) and auto orientation turns a JPEG upright by its EXIF tag (where PHP has exif),
each kept only when no larger, as Strapi does. `strapi:export` and `strapi:import` carry them as
the core store's `plugin_upload_settings`. Email shows the provider, default sender and reply-to
(`camis.email.*`, else Laravel's mailer and `mail.from`/`mail.reply_to`) and sends Strapi's test
email through `StrapiEmail`, which anything sending as Strapi's email service shares.

Known gaps: Overview's logo customization (the menu and sign-in logos) is not built, as the panel's
brand logo is set in the host's panel provider; the homepage layout is Filament's, not editable per
user; Email's verify-connection button is not offered.

Exit: unit tests (`settings-pages.test.ts`); `SettingsPagesTest.php` in the `strapi-api` boot job,
denied paths included.

---

## Phase 40 — the color picker (`ir-schema`, `strapi-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

Strapi ships the color-picker plugin, whose custom field (`plugin::color-picker.color`) holds a
color as a string; strapi-php's getstarted kitchensink uses two. The importer reported every
custom field as a `customField` gap and dropped it.

A field may be a `color`: text holding a color, with an optional `pattern` and `default`. The
importer reads the color-picker's custom field as one (its `regex` as the pattern); any other
plugin's custom field is still a `customField` gap, now naming the field's uid. The Strapi target
writes it back as that custom field and adds `@strapi/plugin-color-picker` to the project's
dependencies when a content type or component uses one. A running Strapi holds the field as a
string (`convertCustomFieldType`), so the runtime schemas a transfer archive carries do too, and
the Strapi API style validates, documents (OpenAPI), types (GraphQL `String`), filters, searches
and sorts it as a string. Filament edits it with its color picker and lists it as a swatch; Express
keeps it as text.

Exit: unit tests in each package; `color.test.ts` checks the generated validator rule, OpenAPI
attribute, GraphQL type, list column and form field.

---

## Phase 41 — a Strapi project's config (`adapter-kernel`, `adapter-strapi`, `adapter-filament`, `cli`)

A Strapi project says how it is run in `config/plugins` (the upload and email providers with their
`providerOptions`, the email plugin's `defaultFrom`/`defaultReplyTo`, graphql's page sizes,
users-permissions' sessions and register fields) and `config/api` (REST page sizes and counts);
a migration lost all of it. The config is code, not a declarative schema, so it is never parsed:
`camis import strapi` runs it (strapi-php's PHP under `php`, Strapi's JS/TS under `node`) with an
`env` that answers every variable with a reference to it, and reads back the settings as written,
no secret included.

`adapter-kernel` names the neutral shape (`DeploymentSettings`: upload storage, mail transport and
default addresses, REST and GraphQL page sizes, account sessions). `adapter-strapi` reads it from
the config (`deploymentSettings`): uploads `local` and `aws-s3` (Strapi 4's and 5's option
shapes), email `sendmail`, `nodemailer`, `sendgrid` (its SMTP relay), `mailgun` and `amazon-ses`.
Anything else is a gap: `uploadProvider` (Cloudinary until Phase 47), `uploadRootPath`, `emailProvider`,
`emailProviderOption` (a nodemailer `service`). `adapter-filament` turns it into the `.env` lines
Laravel's s3 disk and mailers read, plus the `CAMIS_*` keys config/camis.php reads
(`deploymentEnv`), naming the Composer packages a disk or mailer needs. The CLI writes
`deployment.env` (`--env-out`).

Exit: unit tests for each mapping; the CLI reads a `.php`, a `.ts` and a CommonJS `.js` config.

---

## Phase 42 — what the entity validator checks beyond a value (`strapi-schema`, `adapter-strapi`, `adapter-filament`, `cli`)

The validation holes the 2026-11-07 review listed. `StrapiValidator` now checks, as Strapi 5's
entity validator does:

- **unique** (a uid always is): among the other entries' published rows in the locale written,
  the entry written left out; an empty or null value, a draft, and a number its type refuses are
  not looked up. A repeatable component's items may not repeat a unique value, nor hold one another
  entry's item holds. Each rule names where the value is stored (a column, and the child relation
  of a repeatable's items); the controller hands the validator `others()`. Phase 59 takes this to
  every component depth; what it leaves is reported (`uniqueInComponent`).
- **a required relation or file** under `api.documents.strictRelations`
  (`camis.documents.strict_relations`, on by default as a new Strapi project ships it): a creation
  must connect one, an update may leave it out or send an empty connect, a to-one link may not be
  emptied by a disconnect alone. Errors carry the value as Strapi transforms it (`[]` → `{set: []}`).
  A relation's `required` now survives `camis import` and the Strapi export.
- **blocks**: each node of the document tree against Strapi's blocks schema, with its messages.

The **strapi storage layout** validates every write too (the `entityValidation` gap is gone): its
controllers carry the same `RULES` and check uniqueness against Strapi's own `published_at` rows;
its components' unique fields are reported. Its upsert key's duplicate guard (a Laravel
`ValidationException`) is replaced by the validator's Strapi error. GraphQL marks a required
to-one link non-null and OpenAPI a blocks field required, as Strapi's do.

Exit: `constraint-vectors.json` (26 checks, a `Ticket` type and `Code` component added to the
fixture) recorded from strapi-php with strictRelations on; the dynamic zone vectors, OpenAPI and
GraphQL oracles re-recorded for the new types; the storage crosscheck sends the same refused writes
to Strapi and to the PHP app and compares the answers.

---

## Phase 43 — Strapi's email send route (`adapter-filament`)

Strapi's email plugin serves `POST /api/email` (`plugin::email.email.send`): to, cc, bcc, from,
replyTo, subject, text and html, answered with `{}`. Phase 39 gave the project Strapi's email
service (`StrapiEmail`); the route sends through it, filling the sender and reply-to from the
settings. No role Strapi ships holds the action and camis's roles come from the IR, so the public
and authenticated roles are refused (403 `ForbiddenError`) and an API token holding the action
(full access, or custom with `plugin::email.email.send`) sends. A mailer error is a 500, and a
provider's 400 an `ApplicationError`, as in Strapi. Without roles nothing would guard the route,
so it is not served; the OpenAPI document lists it where it is.

Exit: unit tests for the route, the token action and the controller; a feature test sending with
full-access and custom tokens, refusing the shipped roles and a read-only token.

---

## Phase 44 — the rest of the Content Manager (`adapter-filament`)

The audit's P1 left the Strapi-like admin without what Strapi's Content Manager has beyond a list:
filters, Duplicate, the uid field's generator, createdBy/updatedBy and "Configure the view". Each
follows strapi-php's content-manager port.

- **View configuration.** Each content type's resource carries `CONTENT_MANAGER`: its uid and each
  attribute in schema order (`id` first, the timestamps and creators last), with its Strapi type,
  whether the list shows and sorts it, whether the edit view shows it, and its default size in a
  row of 12. `StrapiContentManager` keeps a type's configuration as Strapi's core store does
  (`settings`, `metadatas`, `layouts`, under `content-manager.configuration.<uid>`), makes Strapi's
  defaults (id and the first three listable attributes, ten a page, sorted by the main field, the
  edit layout packed by Strapi's field sizes), and syncs a saved one with the type as it is now. The
  list shows the configured columns in order (the others a toggle away), labelled and sortable as
  configured, with search, filters and bulk actions only where enabled; the edit form is a grid of
  12 per layout row, each field sized, labelled, described and locked as configured, an embedded
  component's fields boxed together, and the fields left out hidden (neither shown nor written).
  A collection type's list, or a single type's edit page, links its "Configure the view" page,
  behind the type's update grant (IR roles have no configure-view action).
- **Filters.** Every list has Filament's query builder over the attributes Strapi filters by:
  text, numbers, booleans, dates, enumerations (as a select), relations (by the target's main
  field; a draft-and-publish target's drafts), the timestamps and the creators.
- **Duplicate.** From a list row and the edit page, behind the create grant. An entry is copied as
  Strapi clones one (`StrapiDocuments::duplicate`): a new draft document in its locale, with its
  components, files and links. An entry with a uid or unique field, or a one-to-one or one-to-many
  relation with an inverse (strapi-php's `getProhibitedCloningFields`), opens the create form filled
  with it instead (`?duplicate=<id>`), naming the fields to change, as Strapi's clone form does.
- **uid.** Made from its target field by strapi-php's slugify while an entry is created (the
  type's name when the target is empty), suffixed `-1`, `-2`, … until no draft in the locale has it;
  regenerated by a button; marked available or taken; refused on save when another document's draft
  in the locale has it.
- **createdBy/updatedBy.** Every content type's table gains `created_by_id` and `updated_by_id`
  (users, null on delete), set by writes the admin panel serves only (an API write records nobody,
  as Strapi's does). The edit form ends with Strapi's Information panel; the list can show and
  filter by both. Publishing keeps the creator and records the publisher.

Not built: components' own view configurations, media thumbnails in the list, importing a Strapi
archive's view configurations, and a relation's main field changing the admin's pickers.

Exit: unit tests; `ContentManagerViewTest.php` in the `strapi-api` boot job, denied paths included.

---

## Phase 45 — Strapi's custom code: lifecycles, policies, middlewares, cron (`ir-schema`, `adapter-filament`, `adapter-strapi`, `adapter-express`, `cli`)

Ring 2 had one seam, an `onPublish` hook, plus `routes/api-custom.php`. A Strapi project also
customizes lifecycles, route policies and middlewares, and cron tasks, and the importer dropped
every such file without a word.

- **IR.** A hook's `trigger` is `onPublish` or one of `beforeCreate`, `afterCreate`,
  `beforeUpdate`, `afterUpdate`, `beforeDelete`, `afterDelete`; only `onPublish` and the two
  `before*` writes may return fields (`hook_output_not_written`), and a hook's fields must be its
  content type's (`unknown_hook_field`). `policies` and `middlewares` put hand-written code on a
  content type's API actions (`list`, `read`, `create`, `update`, `delete`; none means all).
  `schedules` run on a five-field cron. Hooks, policies, middlewares and schedules share one
  namespace of names, since each is a class of that name.
- **Filament.** Each content type's hooks run from its one observer (`creating` … `deleted`,
  as Strapi's database lifecycles run per row); a hook that cannot change the record returns
  `void`. A generated `CamisRouteHooks` middleware sits on the routes of each hooked type, maps the
  controller method to the action, runs its policies (false is Strapi's 403 `PolicyError`
  "Policy Failed", plain 403 on the Laravel API style), then its middlewares through Laravel's
  pipeline. Schedules go in a generated `routes/schedule.php` (`Schedule::call(...)->cron(...)`),
  which `camis scaffold` loads from `routes/console.php`; they run only where cron calls
  `schedule:run`, which DEPLOY.md explains. Every policy, middleware and task is a seeded class in
  `app/Hooks` against a generated contract in `app/Hooks/Contracts`.
- **Strapi target.** A type's hooks share one `lifecycles.ts` (before a delete the row is read
  first, since Strapi's event carries only the filter); policies and middlewares are seeded as
  Strapi's global ones and named per action in the core router's `config`; schedules become
  `config/cron-tasks.ts` and `config/server.ts` turns cron on (`CRON_ENABLED=false` stops it).
- **Express** reports each as a downgrade gap.
- **Import.** `camis import strapi` reads the project's code files too (JS, TS, and strapi-php's
  PHP) and reports each it cannot carry over as a gap located by its file: `customController`,
  `customService`, `customRoutes`, `routeConfig`, `customPolicy`, `customMiddleware`, `lifecycles`,
  `cronTasks`, `bootstrap`, `pluginExtension`, `localPlugin`, `adminCustomization`, `customCode`,
  each saying where its behavior goes. The one-line core factories, an empty `src/index`, the
  admin's examples, and files camis generated are passed over. strapi-php's `getstarted` names 13.

Known limits: Route hooks are
on REST only, as Strapi's are (GraphQL has its own resolver policies). Strapi's `afterFindMany`
style read lifecycles, app-wide middlewares (`config/middlewares`), and cron rules with seconds
have no IR form. An import never writes hooks: their code is not declarative.

Exit: golden tests for every emitted file on both API styles and the Strapi target; the
`adapter-filament-boot` job writes reference implementations and checks that `beforeCreate` and
`afterDelete` run, that the policy answers 403 "Policy Failed" and the middleware tags a list
response, and that `schedule:run` runs the schedule, on SQLite, MySQL and Postgres.

---

## Phase 46 — relations inside components, repeatables inside items (`adapter-kernel`, `adapter-filament`)

The last component shapes the Laravel layout reported instead of storing: a relation inside a
component (`componentRelation`), a repeatable inside a repeatable's items (`nestedRepeatable`), and
the files of a component inside an item in a transfer (`componentMediaTransfer`). The kernel's
`expandComponents` takes `componentRelations`/`nestedTables` and hands them back on the row that
holds them (the entry for an embedded component, an item for a repeatable's or a zone member's).
A to-one is a key column on that row (`cta_author_id`, `link_author_id`), a to-many a link table
keeping the targets' order (`menus_cta_topics_lnk`, as Strapi keeps one per component relation),
both unlinked when the target goes; a nested repeatable is a table of its parent item's table.
Strapi's component relations go one way, so one declaring an inverse is still a gap
(`componentRelationInverse`).

Over REST they behave as strapi-php's do: populated only when populate names them (`populate=*`
leaves them out), filtered, sorted, counted and narrowed inside the component's populate, and an
unknown key there refused at its path; a component sent without its id is a new one, so its links
start from none and `connect`/`disconnect` apply to nothing it held; a draft links drafts and its
published version published targets; publishing copies every nested item with its links. Items
that link anything or hold items are written one by one (`StrapiItems`). In the admin, the form's
repeaters nest and pick relations; a zone's Builder picks them by id and holds nested items as
plain repeaters. `strapi:import`/`strapi:export` carry a component's relations as Strapi archives
them (links from the component's uid and archived id) and a nested component's files from its own
uid. GraphQL's component types left the relations out (`graphqlComponentRelations`) until Phase 56.

Exit: `component-vectors.json` (37 checks) and `nested-components-export.tar.gz` (import, export
compared, read vectors) recorded from strapi-php with the fixture's Menu; the existing vector
suites unchanged; ComponentRelationsAdminTest writes, reads back and publishes through the form
and the zone's Builder; the OpenAPI document re-recorded with Menu.

---

## Phase 47 — Strapi's Cloudinary and Sentry plugins (`adapter-kernel`, `adapter-strapi`, `adapter-filament`, `cli`)

The last non-Enterprise plugins strapi-php ports that a migrated project lost: the
`upload-cloudinary` provider and the `sentry` plugin. Both map onto a Laravel package rather than
a port, as Phase 41's S3 and mailers do.

- **Cloudinary**: `deploymentSettings` reads `providerOptions` (`cloud_name`, `api_key`,
  `api_secret`) as a `cloudinary` `FileStorage`; `deploymentEnv` selects `CAMIS_UPLOAD_DISK=cloudinary`
  with `CLOUDINARY_CLOUD_NAME`/`_KEY`/`_SECRET` and names `cloudinary-labs/cloudinary-laravel`.
  config/camis.php's `upload.disks` defines that disk, used while config/filesystems.php has none
  of the name, so the package and its keys are all a deploy adds. `actionOptions` (a folder, tags)
  are an `uploadProviderOption` gap. Files keep Strapi's row shape; `provider_metadata`
  (`public_id`) is not written, so a file uploaded here is addressed by its disk path.
- **Sentry**: `deploymentSettings` reads `config.dsn` and `init`'s `environment`, `release` and
  `sampleRate` as `errorReporting`; `deploymentEnv` writes `SENTRY_LARAVEL_DSN`, `SENTRY_ENVIRONMENT`,
  `SENTRY_RELEASE`, `SENTRY_SAMPLE_RATE` and names `sentry/sentry-laravel`. `camis scaffold`
  patches bootstrap/app.php's `withExceptions` to `Integration::handles($exceptions)` behind a
  `class_exists` guard. `sendMetadata: false` and other `init` options are `errorReportingOption`
  gaps. Strapi reports every error a request throws; here a `StrapiError` (a client's mistake) is
  not reported, as it is not logged.

Exit: unit tests for each mapping and the bootstrap patch; the strapi-api job boots with the patch
and stores an upload on a disk config/camis.php defines.

---

## Phase 48 — Strapi's Content-Type Builder (`adapter-filament`, `cli`)

Strapi's admin has a Content-Type Builder; camis's content model is the IR, which stays the single
source of truth. The builder is a Filament page in Strapi's place in the main menu: the model's
collection types, single types and components (by category) in a side menu, the chosen one's
fields in a list with Strapi's type names. The media library's file type is hidden, as Strapi
hides it. Whoever may change the admin's settings (`user.update`) may open it when the project has
roles.

- **Read-only** (production, or any app not run by `camis develop`): it shows the model the app was
  built from, which the generator ships as `resources/camis/schema.json`, and says why it cannot
  edit.
- **Editable** under `camis develop` (Strapi's `strapi develop`): the command builds the project,
  writes `CAMIS_PROJECT_CONFIG` and `CAMIS_BUILD_COMMAND` into the Strapi-style Filament app's
  `.env`, syncs its database and serves it. With APP_ENV=local the page then offers Strapi's
  dialogs: create a collection type, single type or component; edit a type's display name, plural,
  Draft & Publish and Internationalization, or a component's category; delete either; add, edit
  and delete fields of every IR type through Strapi's field cards and Basic/Advanced settings. An
  edit is applied to the project's IR (keys the dialogs do not show are kept; a type's or
  component's name, its API ID, cannot change, as in Strapi), and to its roles file: a deleted type
  leaves no grant, a type without Draft & Publish no publish action, and the type an edit made or
  changed is the `super-admin` role's to do everything with, as Strapi's Super Admin. Then
  `camis build` runs, which validates the IR; when it fails both files are put back and the dialog
  shows why. A refused edit (a taken name, a reserved one) writes nothing.
- **`camis:schema-sync`** brings the database up to the rebuilt app and keeps its rows, as Strapi's
  schema sync does. A new type renumbers the generated migrations after it, so a migration is known
  by its name without its number: each generated migration is replayed into a recorder (pretending,
  so a migration's seeded rows are not written twice); a missing table is created; an existing one
  gains the columns it lacks (nullable, as Strapi's columns are; with their foreign keys outside
  SQLite) and loses those no generated migration declares; a table a recorded migration created
  that none creates now is dropped; the migrations table then lists exactly the generated
  migrations, and `migrate` and the role seeder run. It refuses to run outside APP_ENV=local
  without `--force`.

Known gaps: a field's type cannot change once made (Strapi allows only a few such changes; here
only within its card: short and long text, a number's format, a date's type; Phase 71 lifted it); a renamed field or
type loses its data, as in Strapi; custom fields beyond the color picker are not offered (Phase 72 offers registered ones); the
builder edits only through the first Strapi-style Filament target (Phase 73 wires every one). (Phase 69 closed the others.)

Exit: unit and golden tests (`content-type-builder.test.ts`, `develop.test.ts`);
`ContentTypeBuilderTest.php` in the `strapi-api` boot job (read-only view, denied path, edits
written to the IR and roles, a failed build put back, the schema sync on SQLite), and
`schema-sync-check.php` against the job's served database on sqlite, mysql and pgsql.

## Phase 49 — what a real migration still tripped on (`adapter-kernel`, `adapter-strapi`, `adapter-filament`, `cli`)

Found moving sitlab (a Strapi 5 project on strapi-php with a PWA client) onto CAMIS end to end:
its conformance fixtures, its PWA's sign-in flow, an export/import of real content and the admin.

- **CORS**: the app emits `config/cors.php` with `strapi::cors`'s defaults (every path, credentials
  allowed, Strapi's methods, headers and max age; `CAMIS_CORS_ORIGIN` for the origin list).
  Laravel's own defaults answer `Access-Control-Allow-Origin: *` without credentials, which a
  browser refuses for a client that sends `credentials: 'include'` to keep its refresh cookie.
- **Upload security**: `upload.config.security.allowedTypes` / `deniedTypes` import as
  `CAMIS_UPLOAD_ALLOWED_TYPES` / `CAMIS_UPLOAD_DENIED_TYPES` and `StrapiMimeTypes` enforces them on
  every upload, in the order of Strapi's mime-validation (a non-list is an `uploadSecurity` gap).
  The Content API keeps the files that pass and refuses only when none does, as Strapi does.
- **Users on a migrated project**: `camis new --from-strapi` and `camis import strapi` declare the
  builtin User type, so the super-admin holds the user grants that the Users, Roles and API Tokens
  pages require; without them a migrated project's admin could not make an API token.
- **Wire details**: an enumeration's allowed values end with an empty string (as Strapi's yup
  prints `null`), a populate key naming a field that cannot be populated reports the field's path
  (through each `populate` key in the object form), and the default roles carry Strapi's
  descriptions.
- **`camis new --skip-scaffold`** leaves the build for after the scaffold, which refuses a
  non-empty directory.
- **A role's documentId**: Spatie's roles table gains `document_id` (in a migration named
  `9999_12_31_…` because Spatie's is named for the day it was published), `strapi:import` keeps
  the archive's for the role of the same type, `strapi:export` writes it back, and the API serves
  it (making one the first time a role without one is read) instead of the role's name.

Exit: unit and golden tests for each; new populate vectors; sitlab's conformance suite passes on
strapi-php and CAMIS, and its export imports with 32 of 34 compared API paths identical.

## Phase 50 — Strapi's CORS settings (`adapter-kernel`, `adapter-strapi`, `adapter-filament`, `cli`)

`camis import strapi` reads `config/middlewares` beside `config/plugins` and `config/api`, so a
migrated project keeps the CORS it had instead of `CAMIS_CORS_ORIGIN` set by hand.

- **Read**: the config reader gives back a list config (config/middlewares is one), and a function
  in the settings comes back as `{}` from `node` as it does from `php`.
- **Import**: `strapi::cors`'s `origin`, `methods`, `headers`, `expose`, `maxAge` and `credentials`
  become the neutral `CorsSettings` (a list is literal items or one setting holding a
  comma-separated list; `env()` reads stay references). A per-request option is a `corsOrigin` /
  `corsOption` gap; a middleware list without `strapi::cors` is a `corsMiddleware` gap.
  `keepHeadersOnError` needs nothing: `HandleCors` adds its headers to a rendered exception too.
- **Target**: `deployment.env` gets `CAMIS_CORS_ORIGIN`, `_METHODS`, `_HEADERS` (an empty list → `*`,
  which echoes the requested headers as Strapi does), `_EXPOSE`, `_MAX_AGE` and `_CREDENTIALS`;
  `config/cors.php` (now a static runtime PHP file) reads each, defaulting to Strapi's values.

Exit: unit tests for the importer, the env lines and both config readers (TS and PHP lists); the
cors config golden.

---

## Phase 51 — Strapi's admin accounts and admin API (`adapter-filament`, `cli`)

Strapi keeps the admin's accounts (`admin_users`) apart from the API's users (`up_users`); a
migrated project kept its admins in `users`, so `/api/users` listed them and nothing could sign in
the way Strapi's admin API does. Owner's call (2026-11-10), reversing the 2026-10-29 "one users
table" decision.

- **Admin accounts**: every Filament app keeps them in `admin_users` (Strapi's columns: names,
  email, password, `is_active`, `blocked`, `prefered_language`, `document_id`) as `App\Models\AdminUser`.
  The generated `config/auth.php` gives them an `admin` guard and leaves `web` to the API's users;
  `camis scaffold` signs the panel in on it (`->authGuard('admin')`). An AdminUser holds the IR's
  admin roles on the web guard the roles are seeded on; AdminAccess lets in an active, unblocked
  account holding one. `camis:admin` makes AdminUsers, and the User model is no Filament user.
  Policies decide for `User|AdminUser`; createdBy/updatedBy point at `admin_users`.
- **Strapi's admin API** (Strapi API style, with roles): `GET /admin/init`, `POST /admin/login`,
  `POST /admin/register-admin`, `GET /admin/users/me` and `/admin/api-tokens` (list, create, get,
  update, revoke, regenerate), with Strapi's bodies and errors. An admin access token is an HS256
  JWT under `ADMIN_JWT_SECRET` for 30 minutes, taken by the admin API only; API tokens need the
  grant the API Tokens page needs (`user.update`). The page moves to `settings/api-tokens`, Strapi's
  own path, which frees `/admin/api-tokens`. `routes/admin.php` is required from
  `routes/transfer.php`, so an existing app needs no bootstrap patch.
- **Settings › Admin users** lists, invites and edits admin accounts (admin roles only).
- **`php artisan strapi:import-admins --database=…`** brings a Strapi project's admin accounts over
  from its database (an export holds none), keeping documentId, names, state and the bcrypt hash
  (`$2a$` read as `$2y$`); Super Admin becomes `super-admin` (else the first admin role), another
  role the admin role of its name, and a role with no match is reported.

Exit: unit and golden tests; AdminAccountsTest (guard, `/api/users`, sign-in errors and expiry,
register-admin, API tokens with denied paths, the Admin users page, the import); the boot job's
admin access step checks an API user never validates on the admin guard.

## Phase 52 — Strapi's admin roles and their permissions (`adapter-strapi`, `adapter-filament`, `cli`)

Phase 51 imported admin accounts but matched their roles by name to admin roles someone had written
by hand. A Strapi project's admin roles live in its database, not in `strapi export`, so they are
read from there (a SQLite file; `node:sqlite`; Phase 60 adds MySQL and PostgreSQL).

- **`camis import strapi … --admin-roles-from <data.db>`** and **`camis new --from-strapi …
  --admin-roles-from <data.db>`** add Strapi's admin roles to `roles.json`, flagged `admin`, after
  the users' roles and the super-admin (Strapi's Super Admin, which may do everything, is not read).
  A role is named after Strapi's name in kebab case (Content Writer → `content-writer`), or
  `admin-<name>` when a users' role has the name.
- Permissions are the inverse of the admin projection: content-manager actions on a type (and on
  the users), and the media library's upload actions (`FILE_ADMIN_ACTIONS`: a camis action is
  granted once the role holds every upload action it stands for). A camis grant covers a whole
  type for everyone, so an action Strapi gave under a condition (`admin::is-creator`, until
  Phase 53), on only some fields, or on only some locales, is not granted and is reported (`strapiAdminPermission`), as are
  settings and plugin actions and types the project lacks: an import never grants more than Strapi.
- `strapi:import-admins` finds each account's role under those names.

Exit: unit tests on rows and on a fixture recorded from strapi-php 5.56 getstarted (Editor, Author
and a custom role), CLI tests for `new` and `import`.

## Phase 53 — Strapi's Author role: entries an account created (`permissions`, `adapter-filament`, `adapter-strapi`)

Phase 52 left out every action Strapi gave under `admin::is-creator`, so Strapi's default Author
role came in almost empty. It also showed that a grant's condition was kept per type and action,
not per role: one role's condition narrowed every role holding the action, and two roles' conditions
were "first wins".

- **Conditions per role.** A policy method lets a role holding the action outright through, then
  holds each other role to its own condition (a role's several conditions on one action are
  alternatives). The content API's list scope keeps its single condition, from the roles of its
  users only: an admin account never calls the content API.
- **`record.createdBy`** (`CREATED_BY` in `@camis/permissions`): the admin account that created
  the entry, which HasCreatorFields records in the Strapi API style. Only an admin role's condition
  may read it (an API user's id is a row of another table, and the policy reads it as null for
  one); elsewhere it is a `conditionContext` gap and the grant denies.
- **The Content Manager lists what its roles may read.** Where an admin role reads a type under a
  condition, the model gets a `forAdmin` scope (every row through a role reading outright, the rows
  each other role's condition holds for, nothing for an account holding neither) and the resource's
  `getEloquentQuery` goes through it, so the list, the edit page (404 for another's entry) and the
  homepage widgets show an Author only its own entries. A condition outside SQL lists nothing for
  its roles (`adminListScope` gap).
- **The admin role import** grants an action Strapi gave only under `admin::is-creator` under
  `record.createdBy == user.id`. Other conditions, and is-creator on media library actions (camis
  records no file's creator), are still left out and reported.

Exit: unit and golden tests; CI's `author-role` job overlays the author-role fixture (Story with
draft and publish, Memo without; editor, author and an API role) and runs AuthorRoleTest: the
Author lists, opens, edits, deletes and publishes only its own entries, the Editor every one, an
account without a reading role lists nothing, and an API user is held to neither condition.

---

## Phase 54 — Strapi's Content Manager views come over (`adapter-filament`)

Phase 44 kept a type's view configuration as Strapi's core store does, but a migrated project
started from Strapi's defaults: editors lost the list columns, labels, sorting and edit layouts
they had configured. Strapi's `strapi export` carries every view in its configuration stage
(`plugin_content_manager_configuration_content_types::<uid>` and `…_components::<uid>`).

- **`strapi:import`** keeps each view of a type or component this app has (by its Strapi schemas,
  `resources/strapi/schemas.jsonl`) whole, under `content-manager.configuration.<uid>` (a
  component's under `content-manager.configuration.components::<uid>`), replacing the views kept
  before, as it replaces the other settings; `--exclude config` leaves them alone. A type's list and
  edit form follow its imported view at once, through the sync Phase 44 made.
- **`strapi:export`** writes every kept view back under Strapi's key, its `uid` (and `isComponent`)
  added when a view saved here lacks them, so an archive read in and written out is the one Strapi
  wrote. A type never configured is left out: Strapi makes its default view on its next start.
- **Saving a view** in "Configure the view" keeps what Strapi stored beyond what this admin uses
  (`relationOpenMode`, a relation's `mainField`, the uid), so it goes back to Strapi whole.

Not built here: laying out a component's fields by its view, and a relation's `mainField` changing
the admin's pickers and list column (both done in Phase 70). Both views are kept for an export.

Exit: `ContentManagerViewTest.php` imports `transfer/view-config-export.tar.gz` (strapi-php's
archive with Post's and Hero's views configured) and checks the list, the edit form and a later
save; the boot job round-trips it through `strapi:export` and `strapi-transfer-compare.mjs`.

---

## Phase 55 — Strapi's route pipeline and core routers (`ir-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

Strapi composes a content API route as authenticate, authorize, the route's policies, its
middlewares, then the action. Phase 45 ran the IR's policies before the controller's own permission
check, so a caller its role refuses saw "Policy Failed" where Strapi answers "Forbidden".

- **Policies after the permission.** `CamisRouteHooks` first asks the action's role-level ability
  (`viewAny`, `create`, the new `updateAny`, `deleteAny`) of the type's policy, then the policies,
  then the middlewares. A grant's record-level condition stays with the controller, as Strapi's
  users-permissions has none at the route.
- **A type's served actions.** IR `contentType.options.apiActions` lists the content API actions a
  type serves (absent: every one; a single type has no `list` or `create`), as Strapi's core router
  `only`/`except` does. The Filament target routes only those (Strapi API style: each route;
  Laravel style: `apiResource(...)->only(...)`) and documents only those in OpenAPI; GraphQL keeps
  every operation, as Strapi's `only` is REST's. The Strapi target writes `only`, and a single
  type's router now names its actions `find`, `update`, `delete` (it named `findOne` and `create`).
  Express routes every action and reports an `apiActions` gap.
- **Importing core routers.** `camis import strapi` reads each hand-written
  `src/api/*/routes/*.{js,ts,php}` that calls `createCoreRouter` without running it: its options'
  literals (a JS object or a PHP array; a function or variable reads as opaque and is skipped).
  `only`/`except` become `apiActions`; each served action's `config.policies` and
  `config.middlewares` naming the project's own (`global::x`, `api::<api>.x`, `x`) become IR policies
  and middlewares (`IsOwner`, prefixed with the type's name when two types use one), whose code
  stays a `customPolicy`/`customMiddleware` gap. Reported instead: `routeAuth` (`auth: false`, imported
  since Phase 57),
  `routePrefix`, `inlinePolicy`/`inlineMiddleware`, `pluginPolicy`/`pluginMiddleware`,
  `routeHookConfig`, and `routeConfig` for a router whose options are not literals. strapi-php's
  getstarted Address router (`only: find, findOne`) now imports with no gap.

Exit: golden tests for `CamisRouteHooks` on both API styles; the boot job checks that a Reader, who
holds no delete, is refused before `NoDeletes` is asked, and that an Editor holding delete still
meets "Policy Failed"; `api-actions.test.ts` (Filament routes and OpenAPI), the Strapi target's
router, and `router-config.test.ts`, which reads back the routers the Strapi target writes.

---

## Phase 56 — relations inside components over GraphQL (`adapter-filament`)

Phase 46 stored, served and edited relations inside components over REST, but GraphQL's
component types left them out (`graphqlComponentRelations`), so a GraphQL client of a migrated
project could not ask for a menu link's target.

- **Schema.** A component's type carries its relations as a content type's do (`author: Author`;
  `topics(...)` and `topics_connection(...)` for a to-many), its filters take the target's filters,
  and its input takes the target's `ID` or `[ID]`, as strapi-php prints them.
- **Runtime.** An entry's populate for a component that holds a relation, at any depth, follows the
  selection: each relation inside it with its own filters and sort, each component and file inside
  it that is asked for, and a dynamic zone's members by `on`. A component without relations keeps
  `populate: '*'`. A component's relation reads what that populate brought; a second ask of it with
  other arguments shares the first's.

Exit: the schema test against strapi-php's printed types (Link, MenuItem and Menu spliced into
`graphql-schema.strapi-php.graphql`), and `graphql-component-vectors.json`, recorded from strapi-php
(embedded, repeatable, nested and zoned relations, a connection, a filtered relation, a list filtered
by a component's relation, and a create and update), replayed by the `strapi-api` job.

---

## Phase 57 — Strapi's open routes, `auth: false` (`ir-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

Phase 55 reported a core router action's `config.<action>.auth: false` as a `routeAuth` gap, so a
migrated project's open read routes asked for a session or a public role's grant. Strapi runs no
auth strategy on such a route: a guest, a bad bearer and a token given nothing all reach it, no
role's grant is asked, and its policies and middlewares still run.

- **IR.** `contentType.options.publicApiActions` lists the served actions open to anyone
  (`isPublicApiAction` in ir-schema). Each must be one the type serves (`public_action_not_served`).
- **Import and the Strapi target.** `camis import strapi` turns `auth: false` into a public action;
  an auth scope or strategy object stays a `routeAuth` gap. The Strapi target writes
  `config.<action>.auth: false` back, and `router-config.test.ts` reads it round trip.
- **Filament (Strapi API style, laravel storage).** A public action's route sits in a group of its
  own outside every credential middleware, behind the new runtime `StrapiPublicRoute`, which
  answers every grant the request asks with a `Gate::before` (the route's, a relation's, the
  `CamisRouteHooks` check) and lets a type's list scope skip its row condition as an API token's
  does. `StrapiApiToken` passes such a route by. The Laravel API style and the Strapi storage
  layout report a `publicApiActions` gap, as does Express.

Exit: `public-actions.test.ts` (routes, middleware, scope, gaps), the import and target tests, and
`PublicActionsTest.php` in the author-role boot job (the fixture's Memo list and read are open: a
guest, a bad bearer and a custom token given nothing read them; a user without the grant still
cannot create).

---

## Phase 58 — Strapi's custom routes become endpoints (`ir-schema`, `permissions`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

A Strapi project's own routes files (`{ routes: [{ method, path, handler, config }] }`, beside the
core router) were one `customRoutes` gap each, so a migrated app answered none of them and their
code had nowhere to go.

- **IR.** `document.endpoints`: a route of its own beside a content type, with hand-written code
  behind it (`name`, `contentType`, `method`, a Strapi-form `path` such as `/articles/:id/like`, and
  `public` for `auth: false`). A role's `endpoints` lists those its users may call (Strapi keeps
  that as the role's permission on the handler); the public role's are a guest's. Names share the
  hooks' namespace; two endpoints cannot answer one method and path (`duplicate_endpoint_route`);
  a role naming an unknown endpoint is `unknown_role_endpoint`.
- **Import.** `camis import strapi` reads each hand-written routes file's literal routes: a handler
  `<controller>.<action>` names the endpoint (`article.like` is ArticleLike; a `handle` action
  takes the controller's name alone), `auth: false` makes it public. Reported per route:
  `endpointRoles` (who may call it lives in Strapi's database), `endpointHook` (its policies and
  middlewares), `routeAuth` (an auth scope), `endpointPath` (a regex path, an unknown method or a
  handler that is not a literal), and `endpointContentType` (an API with no content type). A file
  whose routes are not literals stays a `customRoutes` gap. The controller's code stays a
  `customController` gap: it is ported into the seeded handler by hand.
- **Strapi target.** `src/api/<api>/routes/01-endpoints.ts` (generated, ahead of the core router)
  and a seeded controller per endpoint with one `handle` action; `api-roles.json` gives each listing
  role `api::<api>.<endpoint>.handle`. The import reads that back unchanged.
- **Filament (Strapi API style, laravel storage).** Each endpoint's route (`:param` as `{param}`)
  goes ahead of its type's routes, a public one into the `StrapiPublicRoute` group. The generated
  `CamisEndpoints` controller asks the caller's role (an API token was checked before the route,
  and a full-access one calls every endpoint), then the seeded `App\Hooks\<Name>`, which implements
  the generated `App\Hooks\Contracts\<Name>Endpoint`. Elsewhere, and on Express, each endpoint
  is an `endpoint` gap.

Exit: the endpoint tests in each adapter, the import's round trip of the Strapi target's routes,
and `EndpointsTest.php` in the author-role boot job (the fixture's MemoPin, listed by the
authenticated role, and the public MemoCount: params reach the handler, an unlisted role and a
read-only token are refused, a fixed path is not taken for an entry's key).

## Phase 59 — unique fields inside components and dynamic zones (`adapter-filament`)

A unique field below a type's own fields (an embedded component's, a repeatable's item's, one in a
dynamic zone) was a `uniqueInComponent` gap, so a migrated app took duplicates that Strapi refuses.

- **Against the other entries**, as Strapi's entity validator does: a unique field in an embedded
  component, a repeatable's items, a component either embeds, a repeatable inside one, and a
  dynamic zone member's own fields. Each rule names where the value is stored: its column and the
  dotted chain of child relations from the entry (`slots.seats`), which the lookup follows with
  `whereHas`; a zone member's is the member's relation.
- **Within the request**, two items clash only where Strapi compares them: the items of a
  top-level repeatable (and what each embeds), and a zone's members of one component. A
  repeatable inside a component is not compared with itself.
- A component's columns carry no unique index, as Strapi's tables carry none: the check skips an
  empty value and a nested repeatable's own items, which a constraint would refuse.
- Strapi checks no deeper than a zone member's own fields; a unique field below one stays a
  `uniqueInComponent` gap, as does every one on the Strapi storage layout.

Exit: `unique-components.test.ts` (each depth's rule and the gaps), and `UniqueComponentsTest.php`
in the unique-components boot job, its answers (paths such as `slots.0.seats.0.code`, the
`N errors occurred` message, an entry keeping its own values, empty values) recorded from
strapi-php.

## Phase 60 — admin roles from a MySQL or PostgreSQL Strapi database (`adapter-strapi`, `cli`)

`--admin-roles-from` read only a SQLite file, so a Strapi project in production (MySQL, MariaDB or
PostgreSQL) could not bring its admin roles across.

- **`--admin-roles-from`** takes a SQLite path or a database URL (`mysql://`, `mariadb://`,
  `postgres://`, `postgresql://`), read with `mysql2` and `pg`. The same queries run on each; a
  table's presence is asked of the database's own catalog. JSON columns arrive as text (SQLite,
  MariaDB) or parsed (MySQL 8, PostgreSQL), and either is read.
- What the CLI prints shows a URL without its password.

Exit: `read-admin-roles.databases.test.ts` in CI's `admin-roles-databases` job (MySQL 8 and
PostgreSQL 16 services) loads strapi-php's admin tables, recorded from getstarted on each database
set up as the SQLite fixture was, and imports the same roles and gaps as the SQLite fixture.

## Phase 61 — the Roles page says each condition in words (`adapter-filament`)

The Roles page showed a grant's condition as a Ring 1 expression (`record.createdBy = user.id`).

- Strapi's own condition reads as its admin names it: `record.createdBy = user.id` is **Is
  creator**. Any other is a sentence over the record's fields and the user's values: `Owner id is
  the user's id`, `Visibility is "public" or is creator`, `Published at is not empty`; arithmetic
  keeps its operators, and a call other than `isNull` its compact form.
- The homepage's Entries widget stays as it is: Strapi counts every document of the types a user
  may read, an Author's included, without the is-creator condition (strapi-php's
  `getCountDocuments`), and camis counts the same.

Exit: `readable-condition.test.ts`, and the Roles page's golden.

## Phase 62 — Strapi's admin::has-same-role-as-creator (`permissions`, `adapter-strapi`, `adapter-filament`)

A Strapi admin permission held under `admin::has-same-role-as-creator` was withheld on import.

- **`record.creatorSharesRole`** (`CREATOR_SHARES_ROLE`): true when the account that created the
  entry holds one of the caller's roles. Like `record.createdBy`, only an admin role's condition
  may name it, on a target that records a creator.
- **Import.** `admin::has-same-role-as-creator` becomes `record.creatorSharesRole == true`; a
  permission holding several of Strapi's conditions is granted under their `or`, as Strapi ORs
  them. Any other condition, and either on the media library, is still withheld.
- **Filament.** The policy asks whether the creating `AdminUser` holds one of the account's roles;
  the `forAdmin` scope lists the rows whose `created_by_id` is such an account; the Roles page
  names it "Has same role as creator".

Exit: the import, policy, scope and readable-condition tests, and AuthorRoleTest's Reviewer (the
author-role fixture's role that reads and changes the memos an account of its role created).

## Phase 63 — is-creator on the media library (`adapter-strapi`, `adapter-filament`)

Strapi records the admin account that uploaded a file, and its default Author reads and changes
only its own files; camis recorded no creator of a file, so the Author's media library actions
were withheld.

- **Filament.** `files` carries `created_by_id` and `updated_by_id`, which the File model's
  `HasCreatorFields` fills from the signed-in admin account (an upload through the content API
  records none, as on Strapi). An admin role's file grant may name `record.createdBy` and
  `record.creatorSharesRole`; the media library lists through the model's `forAdmin` scope.
- **Import.** A camis file action stands for several upload actions (`FILE_ADMIN_ACTIONS`); it is
  granted under the condition its conditioned parts hold, and withheld when they hold different
  ones. Strapi's Author imports as create, and read, update and delete under is-creator.
- Not yet carried: a file's creator through `strapi:export`/`strapi:import` archives.

Exit: the import tests (the strapi-php fixture's Author holds its files under is-creator),
`media-creator.test.ts`, and AuthorRoleTest's media library case (the author-role fixture gains
the media library).


## Phase 64 — polymorphic relations (`ir-schema`, `ir-core`, `adapter-strapi`, `strapi-schema`, `adapter-filament`)

Strapi's `morphToMany`/`morphToOne` link a document to documents of any type, and `morphMany`/
`morphOne` read those links back from the other side (as the upload plugin's `related` and
`tag.taggable` do). camis skipped them.

- **IR.** `polymorphicRelation { many }` (the owner, any target) and `polymorphicInverse
  { target, via, viaNames?, many }`, whose `via` must name a polymorphic relation of its target
  (`invalid_polymorphic_inverse`). Components cannot hold either: the import reports a gap.
- **Strapi.** Imported from and written back to `morphTo*`/`morph{One,Many}` with `morphBy`.
  Express reports a capability gap; GraphQL leaves them out with a `polymorphicGraphql` gap
  (both served since Phases 91 and 92).
- **Filament (Strapi API style).** A morphToMany is stored in `<table>_<field>_mph` (owner id,
  `<field>_id`, `<field>_type`, `field`, `order`); a morphToOne in `<field>_id`/`<field>_type`
  columns. `StrapiMorphs` reads and writes them: a list or `set`/`connect`/`disconnect` of
  `{documentId|id, __type}`, deduped, populated with `__type` in link order and counted; a type
  the caller may not read is refused on write and left out on read. Filters, sort, fields and a
  dotted populate on a morph field, a write to a morphToOne, and a missing or unknown `__type`
  answer 400 `Invalid key`, as on Strapi. An inverse reads through the owner's columns, filters
  and sorts, and ignores writes. A draft keeps its own links until it is published.
  `strapi:export`/`strapi:import` carry them as `relation.morph` lines. The Content-Type Builder
  lists them (`Relation with any type (many)`) without offering to edit them, as Strapi's.
- **Deviations kept on purpose.** `fields` applies inside a morph populate (strapi-php answers
  null); a nested populate on a morph is ignored; an inverse carries no `locale: null`; an unknown
  `__type` from a caller who may read everything is 400, not 500; an inverse write is ignored
  rather than a 500.

Exit: `morph-relations.test.ts`, the import/export and invariant tests, and the
`morph-relations` boot job's MorphRelationsTest (the morph-relations fixture, checked against
strapi-php over REST and an export archive).

## Phase 65 — custom fields beyond color (`ir-schema`, `adapter-strapi`, `strapi-schema`, `adapter-kernel`, `adapter-filament`, `cli`)

A Strapi custom field is a plugin's input over one of Strapi's own types, but schema.json names
only the field's uid (`customField: "plugin::stars.rating"`); the type it stores is in the
plugin's code (`strapi.customFields.register`). camis imports only declarative sources, so it
kept color and skipped the rest.

- **IR.** Any field may carry `editor { name, options? }`: the input the source project chose.
- **Import.** `camis import strapi` and `camis new --from-strapi` take `--custom-field
  <uid>=<strapi type>`, repeatable; a named custom field imports as that type with its editor
  (and its `options`), in content types and components. An unnamed one stays a `customField`
  gap whose message says which flag to pass.
- **Export.** A field with an editor writes back as `type: customField` with its uid and options;
  the runtime schemas of an export archive hold it as the stored type beside the uid, as Strapi's
  `convertCustomFieldType` does.
- **Filament.** The value is its type everywhere (validation, REST, OpenAPI, transfer); the admin
  shows that type's own input and reports a `fieldEditor` gap per field. The Content-Type
  Builder keeps a field's editor when it edits the field.

Exit: the import, export and runtime-schema tests, `field-editors.test.ts`, and the CLI's
`--custom-field` cases.

## Phase 66 — replace and crop a media file (`adapter-filament`)

Strapi replaces a file in place (`POST /upload?id=` with a file, and the admin's "Replace media")
and crops an image in its admin, over the original or as a copy; camis's replace gave the file a
new hash, so its url and every cached link to it changed, and its admin had neither.

- **REST.** A replacement keeps the file's id, hash and extension (so its url), takes the new
  file's name unless its `fileInfo` names one, keeps the info it leaves out, and has its formats
  made again. The media vectors' replace cases are recorded from strapi-php.
- **Admin.** The file's edit page takes a replacement upload, saved with the dialog's name and
  info as Strapi's admin sends them. An image's Crop action opens Filament's image editor on a
  copy of the original; the result replaces it, or with "Keep the original" is stored as a new
  file with the same name, info and folder (Strapi's "Duplicate & crop", which needs create).
- Not followed: a non-image replacing an image keeps no width and height (Strapi keeps the old
  ones), and a replaced image with no formats reads `null` (strapi-php `[]`, Strapi `{}`).

Exit: the media vectors' replace cases on every database, and MediaAdminTest's replace and crop
cases.

## Phase 67 — admin interface languages (`adapter-filament`, `cli`)

Strapi's admin speaks each admin's interface language (`preferedLanguage`, picked on the profile
page among the admin's `config.locales`). camis kept the column and imported it with the admin
accounts, but its admin had no profile page and always spoke the app's locale.

- **Panel.** `camis scaffold` (and `patchAdminPanelProvider`, which completes a panel an earlier
  camis put on the admin guard) gives the admin panel `AdminProfile` and the persistent
  `AdminLocale` middleware.
- **Profile.** Names, username, email, password (with the current one), and an interface language
  among `CAMIS_ADMIN_LOCALES` (`config/camis-admin.php`, default `en`), each by its own name.
- **Locale.** Each admin request speaks the signed-in admin's language when it is one of those
  locales, else the app's; Filament ships its own strings in most of Strapi's admin languages.
- Not imported: Strapi keeps `config.locales` in `src/admin/app.(js|tsx)`, code rather than a
  declarative file, so a project names its languages in `CAMIS_ADMIN_LOCALES`.

Exit: the scaffold patch tests and AdminAccountsTest's interface-language case.

## Phase 68 — what a second sitlab migration found (`adapter-filament`)

A fresh end-to-end run of sitlab (strapi-php → camis, after Phases 64–67): re-imported
`camis.json`, `roles.json` and `deployment.env` came out unchanged, its seven conformance fixtures
pass on both runtimes, and an export → `strapi:import` left the REST answers identical except for:

- **Milliseconds.** Strapi keeps them in every datetime; the Laravel storage layout kept seconds,
  so the PWA's `sort=updatedAt:desc` could not order two writes in one second, and every imported
  time lost its milliseconds. On the Strapi API style, a content type's, a component table's and
  the media library's files and folders', and the i18n locales' `created_at`, `updated_at` and
  `published_at`, and every `dateTime` and `timestamp` field, are `(…, 3)` columns; their models
  use `HasMillisecondTimestamps` (`Y-m-d H:i:s.v`). A filter value and an imported time take the
  format of the model they land on, so Laravel's own tables (users, roles, admin accounts), which
  keep seconds, are still filtered and imported in seconds. An app migrated before keeps
  its second-precision columns until they are rebuilt (writes round to the column), and on SQLite
  an `$eq` filter misses rows stored without milliseconds.
- **Roles over the content API.** strapi-php lists the users-permissions roles
  (`GET /users-permissions/roles`, `/roles/:id` with the permission tree, `/permissions`) to an API
  token holding the action; camis forbade them to everyone. They are now served to such a token
  (full access; read-only for find/findOne; custom tokens given `role.find`, `role.findOne` or
  `permissions.getPermissions`, which the API Tokens page now offers; the writes are not offered). The admin's own roles are
  left out, as Strapi keeps them apart; a session still gets 403, and so does every write, as the
  grants are the IR's. The tree lists the actions the API Tokens page knows (Strapi also lists the
  Content-Type Builder's and a few others camis does not serve).
- **Role times.** `strapi:import` gives a role the archive's `createdAt` and `updatedAt` beside its
  documentId (Spatie's roles table keeps seconds).

Left as they are, and listed in sitlab's README: after `/auth/logout` camis refuses the session's
access token at once where Strapi honours it until it expires (deliberate); a project without a
localized type has no `/api/i18n/locales` (Strapi's i18n plugin always answers with the default
locale); a `time` field keeps seconds (Strapi's keeps milliseconds); a type without Draft & Publish answers its `createdAt` as `publishedAt`, where Strapi
stores its own a millisecond or two apart. After the change sitlab's export → import gives 44 of 46
paths identical to the millisecond (ids aside): the other two are the roles' user counts (users
made after the export) and the locales list.

Exit: `migration.test.ts`, `generate.test.ts` and `sessions.test.ts` cases; ApiTokensTest's
roles, session and millisecond cases in the `strapi-api` boot job.

## Phase 69 — the Content-Type Builder's remaining dialogs (`ir-schema`, `strapi-schema`, `adapter-strapi`, `adapter-filament`)

Phase 48 left out what Strapi's builder says about a type beside its fields, and two of its
relation kinds; its schema sync kept a column's old type.

- **The IR** gains a content type's and a component's `description`, a component's display name
  (`names.display`) and its `icon` (a name, which a target with an icon set shows). They are
  labels: no name, table or route comes from them, and a target without icons ignores the icon. The Strapi importer reads them from `info` (a component's display
  name only when it is not the one its name gives), the Strapi schema emitter writes them back,
  and a dynamic zone's block in the Filament admin is labelled with its component's display name
  (its name humanized when it has none, as Strapi derives one; the builder's PHP humanizes as
  ir-core does, so the two agree on when a display name is the derived one).
- **The builder's dialogs** edit a type's description, and a component's display name, icon and
  description beside its category; the page shows the description under the title.
- **Strapi's six relation kinds**, in its order: one-way and many-way are the IR's one-to-one and
  one-to-many without an inverse (the other content type does not show them, so the dialog hides
  the inverse's name); the other four keep the inverse optional, as the IR does. A relation without
  an inverse reads back as one-way or many-way.
- **`camis:schema-sync`** records each generated table's declared column types (with their
  sizes and signedness, the columns of generated alterations included) under
  `storage/app/camis/column-types/`, one file per database, so switching databases by env or a
  test run's in-memory database is not taken for the project's; the next sync changes a column whose declared type has
  changed since (as Laravel's `change()` does: nullable, as the sync's added columns are, and
  keeping its values where the database converts them). A change the database refuses (text to a
  number on PostgreSQL) is reported and tried again next time. A sync with no record yet only
  writes one (as does the sync of a database `migrate` has just built), so the first `camis develop`
  on an old database changes nothing.

Exit: `document.test.ts`, `schema.test.ts`, `component-schema.test.ts`, the importer's
`schema.test.ts`, `dynamic-zones.test.ts` and `content-type-builder.test.ts` cases;
ContentTypeBuilderTest's description, relation-kind and column-type cases, and
`schema-sync-check.php`'s type change on sqlite, mysql and pgsql.

## Phase 70 — a component's view and a relation's main field in the admin (`adapter-filament`)

Phase 54 brought Strapi's views over but applied only a type's own: a component's fields stayed
boxed together in schema order, and a relation's entries were always labelled by the target's
first text field.

- **A relation's main field.** Each relation attribute of a resource's `CONTENT_MANAGER` names its
  default `mainField` and the target's fields a view may title its entries by (`mainFields`, each
  with its column: id and the scalar fields Strapi offers). The view's defaults and sync keep
  `metadatas.<relation>.edit.mainField` and `.list.mainField`, a field the target no longer has
  falling back to the default. Another main field than the default labels the form's picker by
  that column (and searches it), and a to-one relation's list column shows it (not sortable then).
- **A component's own view.** The Strapi-style form hands an embedded component's fields, a
  repeatable's items and a dynamic zone's blocks to `StrapiContentManager::component(uid, fields)`,
  keyed by each field's key on the API (a component embedded in it handed over the same way).
  With a view kept under `content-manager.configuration.components::<uid>` (as `strapi:import`
  keeps Strapi's), its edit layout's rows become grids of 12, each field sized, labelled,
  described and locked as configured; a field the view does not lay out follows full width rather
  than being hidden, since a component's view is not synced here. Without one, its fields keep
  their schema order.

Not built: choosing a relation's main field in "Configure the view", configuring a component's view
here, and a relation's main field inside a component's view (all three in Phase 74).

Exit: `admin.test.ts` cases; ContentManagerViewTest's main-field and component-view cases in the
`strapi-api` boot job.

## Phase 71 — a field changes to a type in another group (`adapter-filament`)

Phase 48 let a field change type only within its card (short and long text, a number's format, a
date's type). Strapi's builder does not change a field's type at all; here, as the IR is the source
of truth and the sync keeps the data, a field may become a type of another card.

- **The builder's field dialog**, editing a field kept in one column of its type's table (text,
  rich text, number, date, boolean, JSON, email, enumeration, uid, Markdown, color), offers every
  such card: text to number, number to text, text to date, and so on. The field keeps its name and
  the keys the dialog does not own, and only the settings its new type has (a length limit goes
  with text). A uid made from a field that is no longer text is made from nothing. A field whose
  data lives in tables of its own (media, relation, component, dynamic zone) keeps its card: it is
  deleted and added again.
- **`camis:schema-sync`** converts a column whose recorded type is in another group than its
  declared one (text, integer, decimal, boolean, date, datetime, time, JSON), which no database
  converts in place alike (PostgreSQL refuses text to integer; SQLite keeps "abc" in an integer
  column): a column of the new type takes each value as `ColumnConversion` carries it over, the
  old column goes with its indexes, the new one takes its name and its unique index. A number is
  rounded as SQL rounds, a boolean reads and writes true and false, a date is parsed, JSON keeps
  valid JSON text and quotes the rest; what the new type cannot hold is emptied. A conversion cut
  short is started over on the next sync. A change within a group still goes through `change()`.

Exit: `content-type-builder.test.ts` cases; ContentTypeBuilderTest's type change, conversion and
refused-change cases, and `schema-sync-check.php`'s text-to-number conversion on sqlite, mysql and
pgsql.

## Phase 72 — custom fields registered as Strapi registers them (`adapter-kernel`, `adapter-filament`)

Phase 65 kept a Strapi custom field as its stored type with its uid as the field's `editor`, but
the admin showed the type's own input and the builder offered only the color picker. Strapi
registers a custom field in two halves of a plugin's code: `strapi.customFields.register` (name,
plugin, type, inputSize) and the admin's `app.customFields.register` (label, description, icon,
its Input, its options).

- **`App\Support\CustomFields`** (static runtime, every Laravel-storage app with the Strapi API
  style or a field with an editor) takes both halves in one call: Strapi's name, plugin, type and
  inputSize, with its checks and messages (a type of Strapi's ALLOWED_TYPES, password left out as
  camis stores none; a name that is an object key; an input size of 4, 6, 8 or 12; a uid
  registered once), its uid `plugin::<plugin>.<name>` or `global::<name>` (a schema's
  `plugin::<plugin>.<name>` finding one registered without its plugin, as strapi-php does), and
  the admin's label, description, icon, `input` (`fn (string $name, array $options): Field`) and
  `options` (`fn (): array` of the builder's form components). The project registers its own in
  **`App\CustomFields\Registrations`**, seeded once and never overwritten.
- **The admin** edits a field whose editor is registered with its input, given the field's editor
  options; with none registered (or no input) it shows the type's own, and the `fieldEditor` gap
  says where to register it.
- **The Content-Type Builder** offers each registered custom field after Strapi's cards, by its
  label and description; its settings are those of the type it stores, plus its own options, kept
  as the field's editor options. A field edited with a registered one reads back as its card; the
  card of Strapi's own type drops the editor; an editor nothing here registers is kept.

A registered custom field's input size in the Content Manager's view came in Phase 75.

Exit: `fields.test.ts`, `generate.test.ts`, `field-editors.test.ts`, `php-literal.test.ts` and
`content-type-builder.test.ts` cases; ContentTypeBuilderTest's registration, builder and kept-editor
cases.

## Phase 73 — the builder edits through every target (`cli`, `adapter-filament`)

`camis develop` wired only the first Strapi-style Filament target, so only that app's
Content-Type Builder could edit, and an edit made there left every other such app's database
behind the rebuilt code.

- **`camis develop`** writes `CAMIS_PROJECT_CONFIG`, `CAMIS_BUILD_COMMAND` and
  `CAMIS_DEVELOP_APPS` (every such app's directory, joined by the path delimiter) into the `.env`
  of every Strapi-style Filament target on the laravel storage layout (each out once), syncs each
  one's database, and serves the first, or the one `--target <out>` names (as the config names
  it, or as a path from where camis runs).
- **An edit** in any of them rebuilds every target, as before, syncs this app's database (a
  failure there is the edit's, as before), then runs `camis:schema-sync` in each other app
  `CAMIS_DEVELOP_APPS` lists, with this app's `.env` variables unset so the other reads its own.
  An app whose sync fails is named in a warning beside "Saved": the edit stays, and the next apps
  still run.

Exit: `develop.test.ts`'s every-target and `--target` cases; ContentTypeBuilderTest's
every-app case.

## Phase 74 — "Configure the view" for relations and components (`adapter-filament`)

Phase 70 applied a relation's main field and a component's view as Strapi stored them, but the
admin could set neither.

- **A relation's entry title.** "Configure the view" offers an "Entry title" for each relation in
  the edit view and in the list, among the target's fields `mainFields` names (one it does not name
  is refused). One Strapi stored that the target does not have here shows as the default, and
  saving the default keeps it, for the export.
- **A component's view.** `app/Support/StrapiComponentViews.php` (generated) holds each component's
  attributes as a type's `CONTENT_MANAGER` has them (`id`, then its fields, a relation's entry
  titles and a nested component's uid included; as Strapi's, neither its id nor a relation sorts,
  so neither is its entry title), and a type's component attribute names its component's uid. The page `ConfigureComponentView` (`?component=<uid>`, out of the navigation)
  edits the component's entry title and its edit view, saved under
  `content-manager.configuration.components::<uid>`; the edit view of a type that uses the
  component links to it. Configuring one takes the Settings grant (`user.update`), as Strapi gives
  components.configure-layout to its admins.
- **Inside a component.** With a kept view, `StrapiContentManager::component` lays the component
  out by that view synced with the component as it is now, and a relation inside it is titled by
  the main field its view names. A field the view leaves out still follows, full width.

Exit: `admin.test.ts`'s component-views case; ContentManagerViewTest's entry-title,
component-view and settings-grant cases in the `strapi-api` boot job.

## Phase 75 — a custom field sized by its registration (`adapter-filament`)

Strapi sizes a custom field in the Content Manager's edit view by the `inputSize` its
registration gives (`getDefaultFieldSize`), and one that is not resizable keeps that size
(`isAllowedFieldSize`). Phase 72 checked `inputSize` but sized the field by its stored type.

- **The views** (a type's `CONTENT_MANAGER`, a component's `StrapiComponentViews` entry) name the
  custom field an attribute is edited with (`customField`, its uid), as only the running app knows
  what is registered.
- **`StrapiContentManager`** sizes such an attribute by the registered `inputSize` (its default
  size, and whether "Configure the view" offers other sizes), wherever it used the type's: the
  default edit layout, fields appended to it, a saved size the attribute no longer allows (sent to
  the end at its default), and the sizes the form offers. Unregistered, or registered without an
  `inputSize`, it keeps its type's size.

Exit: `content-manager.test.ts`; ContentManagerViewTest's custom-field size case in the
`strapi-api` boot job.

## Phase 76 — a repeatable component's items titled by its main field (`adapter-filament`)

Strapi's edit view titles each item of a repeatable component by the value of the component's
main field (its view's `settings.mainField`: the first string attribute unless "Configure the
view" names another), and an item without one by nothing. The admin showed every item untitled.

- **`StrapiContentManager`** gives every repeater of a component attribute an item label: the
  item's value of the main field the component's view names (synced with the component as it is
  now), at the top level and inside components, laid out by a saved view or not.

Exit: ContentManagerViewTest's item-title case in the `strapi-api` boot job.

## Phase 77 — a relation picked on the side that holds no key (`adapter-filament`)

Strapi's edit view shows a relation on both of its sides. The admin offered a many-to-one's,
a one-to-one's and a many-to-many's owning side, and a many-to-many's inverse, but neither a
many-to-one's inverse (an author's books), a one-to-many's own side, nor a one-to-one's inverse,
whose keys sit on the other type's rows.

- **The picker** (`relations.ts`): a multiple select for a one-to-many's many (a one-to-one's
  inverse picks one), among the other type's entries as its other pickers offer them (a
  draft-and-publish type's drafts, a localized type's rows in the entry's locale), in the view as
  the type's other relations are.
- **`App\Support\InverseLinks`** (static runtime, any Laravel-storage app with such a relation)
  reads the linked rows in link order, and writes the picked ones' keys one by one: a row not yet
  linked joins the end of the list (its `<field>_ord`, where the type keeps Strapi's link order),
  a row from another entry moves, a row taken off is unlinked. Only the link changes: the rows'
  timestamps and events are left alone. A required key is never emptied: taking a row off is
  refused, naming the field.

- **Deviation kept on purpose: a link written from the side that holds no key is an update of
  each row it moves.** Strapi lets the inverse side link (a property's `events`, an event's
  `agendas`, a property's `plaque`) without checking the rows that hold the key. camis treats such
  a write as an update of each row it links or unlinks: rows a `connect` adds, a `disconnect` takes
  off, a `set` or plain list leaves out, and the row a one-to-one link displaces from its last
  holder. Each must pass the writer's `update`, before the write and again as written, inside the
  write's transaction; a refusal is 403 (Strapi's error envelope on the API, an error on the
  field in the admin) and writes nothing. A role with no update of the type holding the key may
  not write the inverse at all. Which row counts as updated: on the side that holds the key (an
  event's `property`, an agenda's `events`, a declared pivot, a morph link) the written entry
  alone; on the inverse (holder `target`: a one-to-many's many, a one-to-one's inverse, a
  many-to-many's inverse), each row at the other end. A polymorphic inverse is read-only. On the
  Filament target this holds on the admin (`InverseLinks::sync`), and on the Strapi API style's
  REST, GraphQL (its resolvers run the same controllers) and MCP tools (`StrapiRelations::link`).
  The Strapi target checks only before the write: its content API refuses an inverse to a role
  whose update of the other type reads that relation (its id or a path through it), or that does
  not update it (`apiInverseRelationWrite`, a downgrade; an error for a single type, whose
  controller is Strapi's), and it also checks the other end of a link written from the owning
  side where that type has rules. Strapi's content manager links from the inverse unchecked:
  `adminInverseRelationWrite` is an error where the admin-panel copy of a role writes the inverse
  (an admin role's write, or a non-admin role's write no condition narrows) and does not update
  the other type outright. Express writes only the row's own columns and its own morph links, so it
  has no inverse write.

Exit: `relations.test.ts`'s side-holding-many cases; LinkOrderAdminTest's author's-books cases in
the `strapi-api` boot job.

## Phase 78 — the app named after the project (`cli`)

Laravel's skeleton names every app "Laravel", and Filament's panel brand, the admin's page titles
and mail's sender name all read that name, so a project's admin said "Laravel" where Strapi's
shows the project. `camis new` passes the project's name to the scaffold, which writes it as
`APP_NAME` in the app's `.env` and `.env.example` (quoted when a bare value cannot hold it);
`camis scaffold filament <dir> --name <name>` does the same on its own. An app scaffolded before
this keeps "Laravel" until its `.env` is edited.

Exit: `scaffold.test.ts`'s setAppName and naming cases; `new.test.ts`'s project-name case.

## Phase 79 — a dynamic zone's items titled by their main field (`adapter-filament`)

Phase 76 titled a repeatable component's items; a dynamic zone's items still said only their
component's name, numbered ("Hero 1", "Quantity 2"). Strapi's edit view titles each one by its
component's display name and the value of the component's main field ("Hero - Welcome"), and
numbers none. Each block of the zone's Builder takes its label from
`StrapiContentManager::blockLabel(uid, display name, state)`, which reads the main field as
Phase 76's item titles do (the component's saved view, else its first string attribute); the
block picker, which has no state, offers the display name alone. The Builder numbers no block.

Exit: `dynamic-zones.test.ts`'s titling case; DynamicZonesTest's main-field case in the
`strapi-api` boot job.

## Phase 80 — an inverse relation's kind as Strapi names it (`adapter-filament`)

A type's view (its `CONTENT_MANAGER`, what "Configure the view" and the list and edit layouts
read) named the side of a relation holding no key by how many entries it holds, not by the
relation it is: an author's books (a many-to-one's inverse) said `manyToMany`, a profile's article
(a one-to-one's inverse) `manyToOne`. Strapi's schema names each side as that side sees it:
`oneToMany` and `oneToOne`. Each `AdminRelation` now carries that `kind` (a many-to-one's inverse
is one-to-many, a one-to-many's is many-to-one, a one-to-one and a many-to-many are themselves),
and the view takes it from there.

Exit: `relations.test.ts`'s kind cases; `admin.test.ts`'s inverse-kind case.

## Phase 81 — the Content-Type Builder lists a relation on both its types (`adapter-filament`)

Strapi's builder lists a relation with an inverse on both content types ("Relation with Book" on
Author as well as "Relation with Author" on Book); camis's listed it only on the type holding the
field. `ContentTypeBuilderSchema::fields(ir, ref)` lists a type's own fields, then the inverse
side of each relation another type holds to it, of the kind it is from there (Phase 80's flip),
naming its holder (`heldBy`). Its dialog edits the relation as seen from that side: still linking
both ways to its holder, the edit goes to the holder's field (kind flipped back, the two names
swapped, the holder's required and private kept, neither shown); made one-way or pointed at
another type, it becomes this type's own relation and the holder's field goes. Deleting either
side deletes the relation. A new or renamed field may not take an inverse's name. The field
dialog also stopped mistaking the type's last field for the field being edited, which had locked
the kind cards of a new field on a type ending in a media, relation or component field.

Exit: ContentTypeBuilderTest's inverse cases and field-dialog case in the `strapi-api` boot job.

---

## Phase 83 — Strapi's Admin Tokens (`adapter-filament`)

Strapi 5 signs its MCP server's clients in with an admin token (`kind: 'admin'` in
`strapi_api_tokens`): a key that acts in the admin as the admin account that made it, with only the
admin permissions it was given, never more than its owner holds. camis had content API tokens only.

- **Storage.** A migration adds `kind` (`content-api` unless said otherwise, so tokens made before
  it stay content API tokens), `admin_user_owner_id` (the owning admin account; its tokens go with
  it, as Strapi deletes them) and `admin_permissions` (the camis permissions the token was given)
  to `strapi_api_tokens`. `StrapiApiToken` reads only content API tokens, `StrapiAdminToken` only
  admin ones; a name is unique across both, as Strapi's column is.
- **What a token may do** (`StrapiAdminTokens`): a permission it was given that its owner still
  holds. Strapi clamps a token to its owner's permissions whenever a role or account changes; the
  check at use gives the same answer without the sync. An expired token, a token whose owner is
  inactive or blocked, and a content API token presented as one are refused.
- **Settings › Admin Tokens** (Strapi's Administration Panel › Admin Tokens, beside Admin users):
  name, description, created, last used and owner; the create form takes a name, description,
  duration and the permissions, offered as the Roles page groups them and only among the
  signed-in account's own. The key is shown once made and regenerated, to its owner only; an
  account sees its own tokens, a super-admin every one (Strapi's owner-or-super-admin rule).
  Managing them takes `user.update`, as the API Tokens page does.
- **Strapi's admin API** `/admin/admin-tokens` (list, create, get, update, regenerate, revoke,
  `owner-permissions`) with its bodies and errors: `adminPermissions` read and written as Strapi's
  `{ action, subject, properties, conditions }` (content-manager actions on a type's uid; the
  media library's upload actions on the file type), what this app has no permission for dropped as
  Strapi's ceiling drops what the owner lacks; `type` and `permissions` refused.
- **`strapi:import-tokens`** brings a Strapi project's admin tokens over too, owned by the admin
  account of the same email (`strapi:import-admins` first), their permissions translated.

Exit: `AdminTokensTest.php` (the page, the admin API, the owner ceiling, revoked owners, the
import) in the `strapi-api` boot job; golden for the generated permission map.

---

## Phase 84 — Strapi's MCP server and the Content Manager's tools (`adapter-filament`)

Strapi 5 serves an MCP server at `POST /mcp` (`server.mcp.enabled`) for admin tokens (Phase 83).
camis serves the same, off until `CAMIS_MCP_ENABLED=true`, in every Strapi-style app with roles.

- **Transport.** Strapi's stateless streamable HTTP: each JSON-RPC message answered as an SSE
  `message` event, notifications with 202, other methods 405 (`Allow: POST`), and Strapi's order of
  refusals (malformed JSON 400, then a missing or unknown admin token 401 with JSON-RPC -32000,
  then `Accept` 406 and `Content-Type` 415). No session is kept.
- **Methods.** `initialize` (the protocol versions Strapi speaks), `ping`, `logging/setLevel`,
  `tools/list` (the tools whose every policy the token holds and its owner still holds),
  `tools/call` (unknown and disallowed tools refused with -32602, as the development-only `log`).
- **Tools.** Generated in TypeScript with Zod 4 and converted as the MCP SDK converts them, so each
  schema is Strapi's own: per displayed content type list/get/create/update/delete (a single
  type get/write/delete) and publish/unpublish/discard_draft under draft & publish, written to
  `resources/strapi/mcp.json` with what the handlers need (model, serializer, fields, populate).
  A localized type's `locale` lists the installed locales when served.
- **Arguments** (`StrapiMcpSchema`) are checked against the listed JSON Schema with Zod 4's
  messages and order (unions, unrecognized keys, sizes, enums) and Strapi's refinements (a sort's
  field, a relation's `set` alone), defaults filled in.
- **Handlers** (`StrapiMcpContentManager`) answer in the Content Manager's document format:
  fields in Strapi's order, relations as `{documentId, locale?}` on reads and empty on writes,
  creators, localizations, status, and `meta.availableStatus` / `meta.availableLocales`;
  Strapi's "Document not found." and its empty data for a missing version.

Exit: `strapi-mcp-vectors.mjs` replays the recorded strapi-php session (protocol, token
visibility, CRUD, sort/filter/paging, draft & publish, private fields, single and localized
types, components) in the `strapi-api` boot job; vitest compares every tool to strapi-php's
`tools/list`.

---

## Phase 85 — Strapi's MCP Media Library tools (`adapter-filament`)

The upload plugin's ten tools, listed before the content tools as Strapi registers them, for a
token holding the Media Library's actions: `media_list_assets` (folder, mime prefix, name, the
admin's sorts, pages), `media_get_asset`, `media_list_folders` (the tree, siblings by name),
`media_update_asset` (name, alternative text and caption only; null clears), `media_move_assets`
and `media_delete_assets` (per-id `moved`/`deleted` and `failed` reports, deletion a dry run unless
told otherwise), and the folder tools (`create`, `rename`, `move`, `delete`, the last all or
nothing and a cascade). An asset is shown through Strapi's allowlist, and a refused key or folder
name in Strapi's words rather than Zod's.

Exit: the same vectors upload files and drive every media tool against strapi-php's recording.

---

## Phase 86 — config/server and config/admin become the app's env (`adapter-kernel`, `adapter-strapi`, `adapter-filament`, `cli`)

`camis import strapi` read config/plugins, config/api and config/middlewares (Phases 41, 50); what a
migrated app most often needs from the other two files was set by hand. It now reads them too, as
before keeping each `env()` read a reference to the variable, never its value.

- **config/server**: `url` → `APP_URL` (only an absolute address or a variable; a path is a
  `serverUrl` gap), `mcp.enabled` → `CAMIS_MCP_ENABLED` (Phase 84).
- **config/admin**: `apiToken.salt` → `API_TOKEN_SALT` and `transfer.token.salt` →
  `TRANSFER_TOKEN_SALT`, which `strapi:import-tokens`' keys need to verify; `auth.secret` →
  `ADMIN_JWT_SECRET`; `auth.sessions.accessTokenLifespan` → `CAMIS_ADMIN_ACCESS_TOKEN_LIFESPAN`,
  now read by the admin API's access tokens (30 minutes unless set). A `url` other than `/admin` is
  an `adminPath` gap.
- **users-permissions**: `jwtSecret` → `JWT_SECRET` (end users' tokens stay valid);
  `ratelimit` `{ interval, max }` → `CAMIS_AUTH_THROTTLE_PER_MINUTE`, converted to a minute; a
  limit turned off or an interval read at run time is an `authRateLimit` gap.
- A variable the Strapi project reads under camis's own name now keeps its fallback's note, so a
  project still on `example-salt` is told so. config/server often requires the project's own
  modules (cron tasks): one that cannot run here is warned about and costs only its own keys.

Exit: vitest for the reader, the env lines and the CLI; `AdminAccountsTest.php` checks a configured
access token lifespan.

---

## Phase 87 — users and roles keep milliseconds (`adapter-filament`, `cli`)

Phase 68 gave every content type Strapi's millisecond timestamps, but users (Laravel's `users`
table) and roles (Spatie's `roles`) kept seconds: the last differences a sitlab migration found
between strapi-php and camis on `/api/users` and `/api/users-permissions/roles`.

- **Users.** `patchUserModel` (camis scaffold, and the CI boot jobs) gives the User model a
  `getDateFormat()` with milliseconds when the app has `HasMillisecondTimestamps`, which only a
  Strapi API style app does; any other app keeps Laravel's format. A User model patched before gets
  the method once. An app scaffolded earlier keeps seconds on users until its User model has it.
- **Roles.** A generated `App\Models\StrapiRole` (named so a content type called Role keeps its model) extends Spatie's with the concern, and a generated
  `config/permission.php` names it Spatie's role model (only `models`: Spatie merges its defaults
  under every other key), so a role reached through a user, the seeder (now creating roles with
  the configured class), `strapi:import` and the admin are all the one model.
- **Columns.** `9999_12_31_000001_millisecond_timestamps_on_users_and_roles` widens both tables'
  `created_at`/`updated_at` to `timestamp(3)` on MySQL and PostgreSQL, after Spatie's migration;
  SQLite stores the text written, so it skips. A role's and a user's archived times import with
  milliseconds (the importer writes them in the User model's and Spatie's configured role model's
  formats; until Phase 88's fix it used seconds for both, which the sitlab rerun found).
- Filters on users follow the User's format (Phase 68), so `filters[createdAt][$eq]` with
  milliseconds matches.

Exit: vitest for the patch, the generated files and the seeder; `ApiTokensTest.php` reads a user
and a role back with their milliseconds on sqlite, mysql and pgsql; `TransferTimestampsTest.php`
imports strapi-php's archive and reads its user's and role's milliseconds back.

---

## Phase 88 — Strapi's i18n plugin is always there (`adapter-filament`)

Strapi installs its i18n plugin in every project, so `GET /api/i18n/locales` lists the default
locale, Settings › Internationalization manages locales, and the Content-Type Builder's
localization switch has locales to use, before any type is localized. A camis app on the Strapi API
style kept locales only when a type was localized: a migrated project with none (sitlab) answered
`/api/i18n/locales` with a 404.

- The locales table (with its default locale), `App\Models\Locale`, `LocaleController`, the
  Internationalization resource and the `i18n` config keys are generated for every Strapi API style
  app on the laravel storage layout, as are the route, the API token action
  (`plugin::i18n.locales.listLocales`), the transfer map's `plugin::i18n.locale` entry, the
  homepage's locale count, the GraphQL `i18NLocale(s)` queries and the OpenAPI `/i18n/locales` path.
- A content type is still localized only when its `options.localized` says so; nothing else changes
  for one that is not. The Strapi storage layout keeps no locales, as before.
- The list stays open to anyone, as it was for localized projects. strapi-php asks for
  `plugin::i18n.locales.listLocales`, which no role it ships holds, but projects grant it to their
  public or authenticated role so a site can read its locales, and the IR's grants cannot name a
  plugin action; refusing it would break those sites after a migration.

Exit: `i18n.test.ts` generates a project with no localized type and finds every piece above;
`openapi.test.ts` lists `/i18n/locales` for it; `LocalesWithoutLocalizedTypesTest.php` (author-role
boot job, a fixture with no localized type) lists `en`, then a locale added after it.

---

## Phase 89 — a role's plugin services (`permissions`, `strapi-schema`, `adapter-strapi`, `adapter-express`, `adapter-filament`)

Phase 88 left the locales list open to anyone because the IR's grants could not name a plugin
action. A role now carries `services`: `locales.list`, `email.send` and `roles.read`, the plugin
routes a Strapi project grants to its users' roles.

- `@camis/strapi-schema`'s `SERVICE_ACTIONS` names each service's Strapi actions:
  `plugin::i18n.locales.listLocales`; `plugin::email.email.send`; and
  `plugin::users-permissions.role.find` + `role.findOne` + `permissions.getPermissions`.
- Import gives a role a service whose actions it holds in full; one held in part is a
  `strapiPermission` gap, as half of a content type's read is. `listLocales` is no longer taken as
  built in.
- The Strapi target grants a service's actions to the role. The Express target reports a `service`
  gap. The Filament target seeds a `service.<name>` permission for every service, grants the
  role's, and on the Strapi API style `App\Support\StrapiServices` asks for it on
  `GET /api/i18n/locales`, `POST /api/email` and the roles routes: a token holding the action (checked by
  `StrapiApiToken`), a caller whose role holds the service, or the public role for a guest. Any
  other caller is answered 403, as strapi-php does. The Roles page lists the services' actions.
- Behaviour change: a project whose roles name no service no longer lists its locales to
  anyone. Re-import it from Strapi (whose roles hold `listLocales`), or add `services` to the
  roles.

Exit: vitest for the model, import (whole and partial services), each target's projection, the
generated `StrapiServices`, routes and goldens; `LocalesWithoutLocalizedTypesTest.php` (author-role
boot job, whose roles hold no service) answers an anonymous caller 403 and lists `en` to a
full-access token; the strapi-api job's i18n, token and transfer vectors replay against strapi-php's.

---

## Phase 90 — the admin panel at config/admin's url (`adapter-kernel`, `adapter-strapi`, `adapter-filament`, `cli`)

Strapi serves its admin panel wherever config/admin's `url` says (`/dashboard`), while its admin
API stays at `/admin`. Phase 86 only reported such a url as an `adminPath` gap.

- Import keeps a url that is a path under the app as `server.adminPath`, without its slashes, or
  the variable it reads. A url on another host, or `/` (the app's root, where its own routes are),
  is still an `adminPath` gap. `/admin` is the default and is left out.
- The Filament target writes it as `CAMIS_ADMIN_PATH`; `config/camis-admin.php` reads it as
  `path`, with its slashes trimmed, and an empty one (an unset variable) keeps `admin`.
- `camis scaffold` serves the panel at `config('camis-admin.path', 'admin')` instead of the stock
  `->path('admin')`; an app without that config (the Strapi storage layout) keeps `/admin`.
  Strapi's admin API (`/admin/login`, `/admin/api-tokens`, the transfer runner) does not move.

Exit: vitest for the import, the env, the config and the panel patch; the author-role boot job
lists Filament's login at `admin/login`, at `dashboard/login` with `CAMIS_ADMIN_PATH=/dashboard/`,
and Strapi's `POST admin/login` either way.

---

## Phase 91 — polymorphic relations over GraphQL (`adapter-filament`)

Phase 64 served Strapi's polymorphic relations over REST only; the GraphQL schema left them out with
a `polymorphicGraphql` gap.

- **Schema.** As Strapi's graphql plugin types them (`graphql-morph-schema.strapi-php.graphql`, printed
  from strapi-php for the morph-relations fixture, is the oracle): a morphToMany is `[GenericMorph]`
  and a morphToOne `GenericMorph`, where the type's schema declares it (`MorphPlan.order`); neither is
  in the type's filters or input. A morphMany or morphOne inverse is not on the type at all, as on
  Strapi. `GenericMorph` is defined whenever a file or a link can name entries.
- **Runtime.** `StrapiGraphqlTypes::LINKS` names each type's links (key → many);
  `StrapiGraphql` populates a selected link through REST (`populate[<key>]=true`), or fetches it for
  a row whose populate did not, and resolves each entry's member by its `__type`. A type the caller
  may not read is left out, as REST leaves it out.
- **Deviation kept on purpose.** strapi-php answers every link with an internal error ("Missing
  schema in validateQuery", as upstream's association resolver has no target schema for a morph);
  here each link answers the entries REST populates.

Exit: `graphql.test.ts`'s polymorphic cases; `morph-relations.test.ts` reports no gap; the
morph-relations boot job (overlaid with GraphQL) reads a note's links over GraphQL, through a note's
own populate and fetched for a linked note.

---

## Phase 92 — polymorphic relations on the Express target (`adapter-express`)

Phase 64 left the Express target reporting each polymorphic field as unsupported.

- **Storage.** A to-one link keeps `<key>_id` and `<key>_type` (the linked entry's content type
  name) on its owner's row; a to-many keeps a table `<owner table>_<key>` of `<owner>_id`,
  `target_id`, `target_type` and `position`.
- **API.** Generated `src/morphs.ts` reads, checks and writes them. A body and a row carry a link
  as `{ type, id }` under its key (a to-many as a list, kept in order, duplicates dropped); a
  write naming a malformed link, an entry that is not there, or one the caller may not read (no
  read grant, or a record condition hides it) is refused with 400; a read leaves out what the
  caller may not read. An inverse reads as the ids of the readable entries whose link names this
  one (a list, or one id or null), and is never written. A deleted entry takes its own to-many
  links with it. No admin page shows them, as Strapi's Content Manager shows none.
- **Fix found on the way.** The secured API's `permissions/enforce.ts` did not parse (a line
  break before each `as` ended the statement), so no secured Express app booted;
  `syntax.test.ts` now parses every emitted file.

Exit: `morphs.test.ts` (schema, routes, goldens), `syntax.test.ts`, and the boot smoke's sqlite
leg, which drives the links over HTTP (`scripts/morph-smoke.ts`).

## Phase 93 — strapi-plugin-camis: push to and pull from CAMIS over HTTP (`adapter-filament`, `integrations/strapi-plugin-camis`)

`strapi transfer --to/--from` needs a WebSocket, which PHP under FPM cannot keep open (Phase 29's
`remoteDataTransfer` gap). A Strapi plugin carries the same archive over plain HTTP instead.

- **CAMIS.** A transfer token's scopes gate new routes beside the runner's:
  `POST /admin/transfer/push` starts an upload, `PUT /admin/transfer/push/{id}?offset=N` appends a
  chunk of at most 6 MiB (the offset must be the bytes held, so a retried chunk is refused with
  the right size rather than doubled), `POST …/{id}/check` answers `StrapiImport::schemaDiffs()`,
  `POST …/{id}/apply` (`{only?, exclude?}`) runs `StrapiImport`, `DELETE …/{id}` drops it, and
  `GET /admin/transfer/pull` streams `StrapiExport`'s gzipped, unencrypted archive. Uploads live
  apart from the Data transfer page's archives and are dropped after a day.
  `StrapiTransferTokens::demand()` is the one token check, which the runner shares.
- **The plugin** (`integrations/strapi-plugin-camis`, npm `strapi-plugin-camis`, not a pnpm
  workspace member). It writes and restores archives with Strapi's own `@strapi/data-transfer`
  engine, as `strapi export` and `strapi import` drive it. Push is export, chunked upload, check,
  apply. Pull is download, then restore, with schema diffs refused unless forced. An empty
  `options`/`pluginOptions` and the Enterprise types CAMIS does not build are let through. It has
  an admin page (connection, data kinds, check, push, pull, last 20 transfers; RBAC actions read,
  push and pull) and a CLI (`npx strapi-plugin-camis check|push|pull`). The content model is not
  transferred: CAMIS is regenerated from it (`camis import strapi`).

Exit: `transfer-tokens.test.ts` (routes, goldens), `TransferPushPullTest.php` in the boot job
(chunking, resume, check, apply, only/exclude, scopes, pull round trip), the plugin's vitest suite,
typecheck, build and `strapi-plugin verify` in CI. Checked by hand against a Strapi 5.63 project
and a CAMIS app generated from it: push, pull and the admin page.

---

## Phase 94 — row conditions and assigned owners on the Strapi content API (`permissions`, `adapter-strapi`, `adapter-filament`)

The Strapi target projected a grant onto users-permissions actions only, which carry no condition:
an `authenticated` grant with `condition: record.ownerId == user.id` let any signed-in user list,
read, change and delete every user's rows, with only an `apiGrantCondition` warning, and its
`assign: { owner: "user.id" }` did nothing, so a client set and moved the owner. The role also got
`plugin::users-permissions.user.find` (all users' usernames and emails at `GET /api/users`) for the
relation write, and a database seeded once kept it.

- **Shared record filter** (`@camis/permissions`). `recordVariables`, `recordEquality` and
  `toRecordFilter` decide once which conditions a target may answer in its query instead of row by
  row: `eq`/`and`/`or` over `record.<field>` or `record.<relation>Id` against a literal or a user
  variable, typed as Ring 1 compares, plus `caller` parts that read no record variable and are
  decided per request. The Filament list scope compiles its equalities through it (no emitted file
  changed).
- **Strapi target.** A collection type a non-admin role holds under a condition or an assign gets a
  generated controller over the core one (`src/api/<type>/controllers/<type>.ts`), built from
  `src/permissions/api-controller.ts` and the pure decisions of `src/permissions/api-conditions.ts`
  (the Ring 1 runtime, the decisions, and the project's `TABLES`: per-type `RULES`, each type's
  conditions compiled for its own fields, and `HOLDERS`). The role is `ctx.state.user.role.type`;
  a request without a session is the public role. Role names and attribute names are looked up as
  own properties only, so a role named `constructor` is a stranger.
  - `find` runs the document service with the role's read condition `$and`-ed with the client's
    filters, so paging and counts hold only rows the caller may read and no filter widens them.
  - `findOne`, `update`, `delete` load every row of the entry (each version and locale) through the
    query engine and evaluate Ring 1 over `record.*` and `user.*` before acting: an entry the caller
    may not read is 404 `NotFoundError`, as the Filament target answers; one it may read but not
    change is 403 `ForbiddenError`. A guest's comparison with a user variable denies.
  - **Entry queries.** Strapi's `deleteDocument` reads a delete's `filters` into its where, so a
    relation filter there decided whether an entry the caller may delete was deleted: an oracle on
    what the relation reaches, through shapes refused elsewhere too. For a restricted caller a
    delete may carry only `locale` and `status` (anything else is 400: refused rather than dropped,
    so a client never gets an unconditional delete it did not ask for). An update's `filters` are
    400 too: Strapi 5.48's update ignores them (`pickSelectionParams`), but the check then holds
    whatever a later Strapi does with them. `locale` and `status` cannot pick a version the verdict did not check: the
    verdict loads every row of the document. An update naming a locale the document lacks creates
    that locale's row, decided by the update verdict on the existing rows as any update is (Strapi
    treats locales as one document); `status=published` publishes, as Strapi's content API does.
    `findOne`'s filters stay, scoped like a list's: they can only hide the entry the verdict
    already lets the caller read.
  - **Query parameters by allowlist.** For a restricted caller on a type with rules or a reach,
    `scopeQuery` lets through only the parameters Strapi 5.48's content API accepts
    (`ALLOWED_QUERY_PARAM_KEYS`: `filters`, `sort`, `fields`, `populate`, `status`, `locale`,
    `page`, `pageSize`, `start`, `limit`, `_q`, `pagination`, `count`, `ordering`) and, on each
    populate path that reaches a conditioned type (a zone's `on` fragment included), only the
    options `convertNestedPopulate` reads (`sort`, `filters`, `fields`, `populate`, `count`,
    `ordering`, `page`, `pageSize`, `start`, `limit`, `on`); anything else is 400, so a parameter
    a later Strapi adds is refused until reviewed. A populate path that reaches no conditioned
    type is checked at its first level only and passed on as sent. `publicationFilter`
    and `hasPublishedVersion` are refused: their cohorts compile to an EXISTS over the document's
    other version, which would tell whether a version the caller may not read exists.
  - `create` evaluates the role's create condition on the fields sent, an omitted field as its IR
    `default` (which Strapi fills), an assigned relation as the caller's id; it drops the assigned
    fields from the body and sets each from the session after Strapi's validation, so the role need
    not read the user type; `update` drops them, so ownership cannot move. A token or an open route
    leaves an assigned owner unset. A restricted caller's create or update whose `data` is not an
    object is 400 before Strapi sees it.
  - **Reach.** Every content type and component with a path (relation, relation inverse, a
    localized type's `localizations` — i18n's `oneToMany` relation to the entry's other locales —
    component, dynamic zone, or media field, whose file's polymorphic `related` leads to every type
    and component with a media field) to a type some role reads under a condition is a holder; a
    reaching collection type gets the controller too, with no rules of its own. For a restricted
    caller, a populate of a conditioned type — at any depth, in any form (`*`, comma lists, dotted
    paths, arrays, objects, a zone's shared `populate` or `on` fragments) — carries its read
    filter, `$and`-ed with the client's populate filter; a relation filter through one is narrowed
    the same way, so it is no oracle, and so are the filters of a component's populate (and of a
    zone's `on` fragments), whose rows are the holder's but whose relations are not; a sort through
    one (top level, inside a populate, a component's or a fragment's included) is refused with 400,
    since its join carries no filter; a populate of a file's `related` entries under any media field
    is refused with 400. `fields`, `count` and populate paging need nothing more: they select from,
    count and page the rows the filter already narrowed.
  - **Negation.** SQL's NOT of an unknown is unknown: an entry whose scope reads a NULL (no owner, no
    `shared`) drops out of `$not(guess and scope)` when the guess is right and stays when it is
    wrong. So a client `$not` whose subtree crosses a relation into a conditioned type (directly,
    through a component, or further along any path) is refused with 400, at the top level and in
    populate filters. Everywhere else the scope sits in a positive `$and` beside the client's
    filter on that relation, where an unknown never matches, so the rest of the class is safe: a
    `$not` inside a relation's own filter (it wraps only the client's part, the scope stays
    outside), `$ne`, `$notIn`, `$null` and `$notNull` on a related attribute, and an `$or` mixing
    branches (each branch's relation carries its own scope and join). The scope itself has no
    negation: a read condition's filter is `eq`/`and`/`or` only (a negated read condition such as
    `record.shared != true` is an `apiGrantCondition` error), and a null literal compiles to
    `$null`, matching Ring 1's `null == null`.
  - **No linked entry.** Strapi LEFT JOINs a filtered relation, so an entry with no link joins an
    all-NULL row. A scope a NULL satisfies — a null-literal condition (`owner IS NULL`), a null
    user variable, or the filter of a role with no read on the target — and a client shape a NULL
    satisfies (`$null`, `$notNull: false`, a `$not` inside the relation's own filter such as
    `$not: { title: { $notNull: true } }`, an `$or` holding one) together matched that row, so
    "no linked entry" answered unlike "a linked entry you cannot read". Every scope on a joined
    relation is therefore `{ $and: [client, { id: { $notNull: true } }, scope] }`, needing a real
    joined row, and the filter of a role with no read is `id IS NULL AND id IS NOT NULL`, which no
    row satisfies, the all-NULL one included (`id IS NULL` alone matched it; over HTTP Strapi's
    own query validation already refuses a filter through a relation whose target the role cannot
    `find`, so that one is defence in depth, while the null-literal case was reachable). `$ne`, `$notIn` and
    `$notContains` are unknown on a NULL and never matched it; they are covered all the same. A
    populate's own scope and the own type's scope apply to real rows (a populate queries the
    target's rows, a list its own), where `owner IS NULL` is Ring 1's `record.owner == null`;
    the write checks (`refsQuery`, `currentLinksQuery`, `holdersQuery`) carry no scope and test
    ids positively. The engine test checks each such shape for a role with no read, a null-literal
    condition, the public role and an owner condition, through a relation, a component, a parent
    tag and a populate filter.
  - **A relation's own operator.** Strapi reads a bare value (`filters[note]=5`), a list, or a lone
    operator on the relation (`[$eq]`, `[$in]`, …) as a test of the related id; it is rewritten to
    `{ id: … }` so it can sit beside the scope (it was a 500). `$notNull` (or `$null: false`) asks
    for a readable entry; `$null` (or `$notNull: false`) across a conditioned relation is refused
    with 400, since it would count an unreadable entry as none and "none readable" needs a
    negation. The value arrives as a string and is read as Strapi's `parseType` reads a boolean
    (`true`/`t`/`1`, `false`/`f`/`0`); anything else is refused with 400 rather than guessed at; operators mixed with attributes, or two operators, are refused with 400 (Strapi
    throws on both). A filter through a dynamic zone or a file's `related` is not narrowed: those
    are polymorphic relations with no `target`, which Strapi's `processWhere` refuses to filter on.
  - Each relation or component filter becomes its own
    item of an `$and` at its level, the scope beside the client's filter on that same relation:
    Strapi's `processWhere` merges a nested relation's where into its parent with `Object.assign`,
    so two side by side, or one beside the client's own `$and`, overwrote each other (results
    over-broad, never the scope dropped alone); splitting the scope into a sibling would not do,
    since each relation filter gets its own join and on a to-many relation two joins match two
    different entries.
  - **Relation writes.** A write that links an entry of a conditioned type (document id, row id,
    `connect`, `set`, plain arrays; in components and zones) loads its rows and is 403 unless the
    caller may read every one of them, the same answer for one that does not exist. A link both
    sides declare (`inversedBy`/`mappedBy`) shows on the entry at the other end, so writing it
    changes that entry: each entry it connects or disconnects, and on update each entry a
    replacement drops (`set`, a shorthand id or list, `null`, or any write of a to-one side; the
    entry's current links are loaded), must be one the caller may update when its type has rules.
    A link whose other side holds one entry at most (a bidirectional `oneToOne` or `oneToMany`:
    Strapi's `deletePreviousOneToAnyRelations`) takes the entry from its last holder, which must be
    one the caller may update when the written type has rules. A link only one side declares
    (including a unidirectional many-to-many, and every relation in a component) changes nothing at
    the other end and needs read alone. A collection type with a mirrored relation into a type with
    rules is served by the controller too.
  - **The write body's shape (a fix to this phase, carried by Phase 95's PR).** As first merged, a
    relation item was checked by the entry it named and then passed to Strapi whole, and the
    database layer spreads an item's `__pivot` into the join row after the ids (`{ note_id, tag_id,
    ...on, ...item.__pivot }` in `attachRelations`/`updateRelations`), so `{ connect: [{ id: 2,
    __pivot: { note_id: 9 } }] }` linked entry 9, never checked: the `__pivot` hole was in code
    already on master. Now a restricted caller's create or update body is first checked against the
    type's attributes at every depth (the generated `SHAPES` table, `projectShapes` in
    `api-shapes.ts`; `writeShape` in `api-conditions.ts`), and anything else is 400 before any
    decision: a key that is no attribute of the type or component (top-level `documentId`, `locale`,
    `publishedAt`, `createdBy`, `localizations` on an unlocalized type, `__pivot`, `__temp_key__`,
    …); a relation item other than a row id (a number or plain digits), a documentId (a string
    `parseInt` cannot read: Strapi takes `"5abc"` as row id `"5abc"`, which MySQL casts to 5), or an
    object with exactly one of `id`/`documentId` and only `locale`, `status` (`draft`/`published`)
    and `position` beside it (`before`/`after` naming an entry, which must be one the caller may
    read on every row of its document, `start`/`end` booleans, and the `locale` and `status` Strapi
    looks the anchor up in, plus `__type` on a polymorphic relation); `__type` only, and always, on
    a polymorphic item; an operation object other than a non-empty set of `connect`, `set`,
    `disconnect` and `options` (`{ strict: boolean }` alone); a `set` beside a `connect` or a
    `disconnect` (Strapi applies only the set, yet its document service still looks up the others'
    entries); more than one entry on a to-one relation, a polymorphic relation to one or a single
    media field, at any depth (`toOneRelation`, `toOnePolymorphic`, `toOneMedia` in `SHAPES`: Strapi
    keeps the last and checks only what it keeps); a component item with keys other than its
    attributes and a positive integer `id` (Strapi's `deleteOldComponents` refuses an id not on the
    entry); a zone item whose `__component` is not one of the zone's. `null` clears a component, a
    repeatable component or a zone, as in Strapi.
  - **One reading of a relation value.** `relationChange` (`api-conditions.ts`) turns every value
    the body check accepts into the change Strapi makes, `{ mode: replace | change, connect,
    disconnect, anchors }`, and the body check, the reach check, the write plan and the media
    checks all take it: a shorthand (an id, a documentId, an item, a list, `null`) or any `set`
    that is not `null` (a list, an item, one id or documentId) replaces the relation; otherwise
    `connect` adds and `disconnect` removes, a to-one `connect` replacing the link it holds. A
    review found the plan reading `set: "<documentId>"` and `set: 7` as no replacement, so a
    reviewer's set of its own note dropped another member's note from a category unchecked; that
    is fixed by this one reading. `runtime/engine.test.ts` writes every row id form on Strapi's own
    entity manager, to-many and to-one, and compares the links left with the change predicted.
  - **Where the body check applies.** Every collection type served by the generated controller:
    besides the types above, each content type with a relation or media field (its own, an
    embedded component's, or an inverse Strapi gives it) that a restricted role creates or
    updates, or an `auth: false` route opens for either (`linkWritten`, `api-shapes.ts`). A
    collection type served only for this (no rules, no reach, no mirrored link) leaves its reads
    and deletes to Strapi's own controller. A single type is served the same way by
    `bodyCheckedSingle` (`api-controller.ts`, listed in `singles`): Strapi's single type
    controller with only the update of a caller that is not an admin role or an API token (or
    anyone's, on an open route) checked by `writeShape` first, so a `__pivot` cannot name another
    row of the single type (a locale, the published version) or an unchecked target there; its
    find and delete are Strapi's. The single type errors stay (a media field a restricted role
    writes; a reach into a conditioned type it reads; a mirrored relation into a type it does not
    update outright). Not checked: the built-in user (a non-admin write is an `apiUserWrite`
    error) and the media library (the upload API takes only the documented `fileInfo` fields);
    admin roles and API tokens; GraphQL.
  - **A write's response.** A create or update on a served type answers through the same scoped
    query as a read (`scopeQuery` under the caller's reach, the public role's on an open route),
    so `?populate=` on a POST or PUT is narrowed as on a GET, whether or not the role reads the
    type; a served single type's find and update are checked the same way (`checkedSingle`). Every
    path that is not narrowed fails the build, for a reader, a writer and an open route alike: a
    polymorphic relation (`apiPolymorphicReach`) and a single type's reach into a conditioned type
    (`apiRelationReach`). A file's `related` entries are polymorphic too: every type with a media
    field at any depth, and every type leading to one, is served, and a populate of `related`
    under a media field is refused, whether or not a conditioned type holds media (seen on 5.48:
    an anonymous `GET /api/galleries?populate[cover][populate]=related` on an open route returned
    an entry of a type the public holds no grant on; now 400, nested and `*` forms included). The
    upload API refuses every query parameter but `id`, and a non-admin write of the built-in user
    is an error.
  - **Open routes.** An `auth: false` action on a type with a polymorphic relation (its own, or a
    component's or zone's at any depth) fails the build whatever roles the IR names: Strapi
    sanitises such a request with no credentials, which strips an ordinary relation from populate
    but not a polymorphic one (seen on 5.48: an anonymous list returned a note the public may not
    read and an entry of a type it holds no grant on). An open type camis does not serve has no
    media field, no polymorphic relation and no reach into a conditioned type; its query reaches
    Strapi as sent, and each part is safe there: `populate` of an ordinary relation is stripped
    and a relation in `filters` or `sort` is a 400 (Strapi's own sanitiser and validator, seen on
    5.48), `fields` names only its own attributes, and pagination, `locale`, `status`, `_q`,
    `publicationFilter` and `hasPublishedVersion` choose among its own rows, which the route serves
    to anyone already. An open create or update on a single type that reaches a conditioned type
    is an error too: that is conservative, as Strapi strips an ordinary relation from such a
    request's populate and refuses it in the body ("Invalid key", seen on 5.48), but camis does
    not rest on Strapi's sanitiser for it.
  - **The common root cause.** Strapi's sanitizer (`@strapi/utils` remove-restricted-relations,
    `handleMorphRelation`) puts a polymorphic list back only when some entry of it is readable (`if
    (newMorphValue.length) set(key, newMorphValue)`), so a list none of whose entries the caller may
    read reaches the response untouched; every leak of the fourth and fifth review rounds was this
    one. The rule: no polymorphic populate reaches Strapi unchecked for anyone but an admin role, a
    full-access or a read-only API token (see **API tokens**). So a polymorphic relation or inverse
    (its own, or a component's or zone's at any depth) on a type any non-admin role reads or writes
    fails the build, conditions or not (`apiPolymorphicReach`: a role with no condition anywhere
    still gets entries of types it holds no grant on); an open action on one fails it whatever roles
    exist; a populate of a file's `related` is refused under every media field (the entry
    controllers, `checkedSingle`) and on the upload API's `find` and `findOne` (Phase 95; seen on
    5.48: a role holding only File read got another user's note through `GET
    /api/upload/files/2?populate=related`); and an IR with no roles but an `auth: false` route is
    still enforced: the enforcement files and controllers are emitted, the bootstrap stays the
    skeleton's, as there is no role to grant (seen on 5.48 before the fix: with no roles, an
    anonymous `?populate[pic][populate]=related` and `?populate=subj` returned a private entry).
    Only an IR with neither a non-admin role nor an open route emits no enforcement. Every type with
    a polymorphic relation or inverse at any depth, and every type leading to one, is served once
    the rules restrict anyone (a polymorphic link in its holder), and a populate of it is refused
    (400 "Invalid populate of a polymorphic relation"). For roles and open routes this is a runtime
    refusal on top of the build error: a role reading the polymorphic type itself fails the build,
    and otherwise Strapi strips the ordinary relation leading to it, which camis does not rest on.
    The built-in user is a node of the reach graph with its inverses as edges (users-permissions
    serves it, but a relation to it leads on: a board's author to the author's boards), so a
    populate through it is walked, and a type reaching a polymorphic relation or a conditioned type
    only through it is served; on those paths a nested populate beneath an attribute the graph does
    not know (the user's `role`, an admin's `createdBy`) is refused (400 "Invalid populate beneath
    …") rather than passed on unchecked (the two paths left to Strapi are below, issue #113). Live
    on 5.48: a role's `GET /api/albums?populate[curator][populate][boards][populate]=subjects` (and
    `=*`, and `[curator][populate][role][populate]=users`) and the same through an open route
    (`/api/galleries?populate[owner]…`) are 400; `populate[curator][populate]=boards` and `=role`
    are 200. `populate[x][populate]=*` beneath the built-in user expands to the user's inverses
    only, so `role` is not populated. This is a deliberate difference from Strapi, which also
    populates `role`: camis expands `*` to the attributes the graph knows. Every built-in user type
    of the IR is one node (eighth review round), with the union of their inverse edges, because
    users-permissions serves one user. Before this, two built-in user types each became a node with
    the same uid, and only the last one's inverses were walked. A grant on any built-in user type
    counts for `apiUserWrite`, and a grant on any built-in file type counts for `apiRelationReach`
    and for the upload enforcement. The media library was already one node. Each generated holder
    names the relations Strapi adds that the graph does not walk (`unwalked`: every content type's
    `createdBy` and `updatedBy`, and the user's `role`), from the IR, not guessed from the request.
    For a restricted caller, a filter on one of them is refused whatever its value (ninth review
    round: `role=3`, `role[$eq]=3`, `role[$in][0]=4` and `role[$null]=true` were a role-membership
    oracle by role id), and so is a sort through one (400 "Invalid filter through …", "Invalid sort
    through a relation in populate"). Filters and sorts on the entry's own fields (`id`,
    `documentId`, `createdAt`, `publishedAt` included) and on known relations, components and media
    pass, under `$or`, `$and` and `$not` too. These refusals hold on the paths the generated
    controllers walk: a served type's own query and its populates through graph links. Two paths
    stayed Strapi's own behaviour until Phase 122 (issue #113), which refuses them everywhere: a
    type that links to the user but that camis does not serve, and a populatable relation that is
    not a graph link (`populate[ref][filters][writer][role][type]`, where `ref` leads to no
    conditioned type). On those, a populate's filter or sort through the user's `role` (or an
    admin's `createdBy`/`updatedBy`) reaches Strapi unchecked; what it exposes is which role a user
    has (or which admin created or last updated an entry), not an entry the caller may not read. At
    top level Strapi's validator already refuses a filter through `role` (400 "Invalid key role at
    writer.role"). Live on 5.48 with two built-in user types:
    - `GET /api/posts?populate[writer][filters][role][name][$eq]=viewer` and
      `[writer][sort]=role.name` are 400 for a role, and the same through an open route's `[owner]`
      is 400 for an anonymous caller.
    - `[writer][filters][username][$notNull]=true` and `[writer][filters][albums][name][$eq]=…` are
      200.
    - `populate[writer][populate][albums][populate]=art`, through the first user type's inverse, is
      200.
  - **API tokens.** (Phase 122 changes this: a custom token acts on a served route no rule is
    bypassed on, and Strapi 5.67 no longer keeps such a list whole.) Strapi 5.48 authenticates a
    content API token with the strategy `content-api-token` (`@strapi/admin`
    `strategies/content-api-token.js`) and leaves `ctx.state.auth` as `{ strategy, credentials,
    ability }`, `credentials` the stored token, its `type` `full-access`, `read-only` or `custom`
    (only a custom token carries an ability). camis recognises exactly that (`TOKEN_STRATEGY`);
    `api-token` (the name older Strapi releases used; the release camis pins does not) and a type
    Strapi does not issue are refused (403), as an unknown strategy is. A full-access token and a
    read-only token pass unchanged: no row condition applies (a token stands for no role and no
    user) and either reads every type, so Strapi's sanitizer never meets a polymorphic list none of
    whose entries it may read (seen live: a read-only token's `GET /api/boards?populate=subjects`
    returns the Secret it may read through `/api/secrets` anyway, and its create is 403, Strapi's).
    **Custom tokens are not supported on
    enforced routes.** Strapi checks one against its own scopes, but its `handleMorphElements`
    checks each polymorphic entry against the token's ability and keeps the list whole when none
    passes, at any depth of any type: a populate check on served types alone was shown not to hold
    (seventh review round: a custom token reached a Secret through the built-in user, `GET
    /api/boards?populate[author][populate][boards][populate]=subjects`, the same through an album's
    curator, the single type's pin and a PUT's response). So every route camis serves refuses a
    custom token with 403 "A custom API token is not supported on this route: use a full-access or
    read-only token" before anything else: every action of `enforcedController`, `checkedSingle`'s
    find, update and delete, and the upload API's `find`, `findOne`, `upload` and `destroy`
    (fail-closed, as before the sixth round, now deliberate). camis leaves these routes to Strapi,
    each for a reason. `/api/users*`: a custom token is subject to Strapi's polymorphic sanitizer
    behaviour there (live: a custom token holding `user.find` got the Secret through `GET
    /api/users?populate[boards][populate]=subjects`), tracked in issue #111. The content API of a
    type camis does not serve where the rules do restrict someone (a plain type with no link, media
    or polymorphic reach): safe, since nothing polymorphic can be populated from it (a type leading
    to a polymorphic relation, a media field or a conditioned type is served). `/api/i18n/locales`
    and the other allowlisted plugin routes (the users-permissions auth routes): safe, since locales
    hold no relation and the auth routes populate nothing from the query. Every route where the
    rules restrict no one, as no enforcement is emitted there: issue #111. An `auth: false` route
    authenticates no one, so a token sent there is an anonymous request, decided as the public
    role's.
  - **Route sweep (fifth review round).** Every route a non-admin or anonymous caller can reach, and
    whether a polymorphic or relation populate reaches Strapi unchecked there (live probes on 5.48,
    sqlite, with a role holding File and User read beside the ownership fixture's roles):

    | Route | Populate reaching Strapi unchecked | Live probe |
    | --- | --- | --- |
    | Content API of a served collection type (`find`, `findOne`, `create`, `update`) | none: `scopeQuery` scopes every relation into a conditioned type and refuses a file's `related` | 400 for `related` under media, nested and `*` forms |
    | Content API of an unserved type | none: no media field, no polymorphic relation, no reach into a conditioned type (else it is served or the build fails); Strapi strips an ordinary relation the role may not read | ordinary relation stripped |
    | Single type (`find`, `update`) | none when served (`checkedSingle`); a single type reaching a conditioned type fails the build | 400 for `related` |
    | Upload `find`, `findOne` | none: `related` refused in every form (`populatesRelated`); `folder` is Strapi's "Invalid key" for a role that cannot read folders | was 200 with another user's note; now 400 |
    | Upload `upload`, `?id=`, `destroy` | none: the plugin answers with the stored file, populating nothing from the query (`findOne(id)` with no populate) | not populated |
    | `GET /api/users`, `/api/users/:id`, `/api/users/count` | for a role, none: an inverse onto the user that reaches a conditioned type fails the build (`apiRelationReach`), a role reading a polymorphic type fails it too, and otherwise Strapi strips a relation the role may not read (user fields of the IR's own are not emitted, so a user holds no media); camis does not wrap these routes, so for a custom API token a polymorphic populate through an inverse reaches Strapi (issue #111) | role: `?populate=*`, `=role`, `[secrets][populate]=keeper` and `/api/users/:id?populate[boards][populate]=subjects` returned no relation; custom token: `?populate[boards][populate]=subjects` returned a Secret |
    | `GET /api/users/me` | the same (Strapi's default for the authenticated role; camis grants it only when a role lists it) | `?populate=secrets`, `=*`, `=role`, `[role][populate]=permissions` returned no relation, `role` included |
    | `/api/auth/*` | none: they answer with the sanitized user, populating nothing from the query | `POST /api/auth/local?populate=*` populates nothing |
    | i18n `GET /api/i18n/locales` | none: locales hold no relation; 403 unless a role is granted it | 403 |
    | Other allowlisted plugin routes | none: `scripts/content-api-allowlist.json` names only the content API and the users-permissions and upload routes above | — |
    | Any served route and the upload API, with a content API token (sixth and seventh rounds) | full-access and read-only: passed unchanged, every type readable to them; custom: refused (403) on every route camis serves; on a route camis does not serve (`/api/users*`; an unserved type, which leads to no polymorphic relation, media field or conditioned type where the rules restrict anyone; `/api/i18n/locales` and the auth routes, which populate nothing polymorphic; and every route where the rules restrict no one): Strapi's sanitizer, issue #111 where something polymorphic can be populated | full-access 200 with `related`; read-only 200 on reads, 403 on a create; custom 403 "A custom API token is not supported…" on a served list, the single type, a PUT and the upload list |
  - Not narrowed, as on Strapi and the Filament target: admin roles and full-access and read-only
    API tokens (Phase 25; a custom token is refused, above). An
    `auth: false` action (Phase 57) serves its own type's rows to anyone, and its reach is decided
    as the public role's, so a reach-only type's open route still answers. A session whose role is
    not loaded, a role the IR does not grant the type, and an unknown strategy are refused.
- **Gaps.** What the content API cannot enforce fails the build (`error`), located by type and role.
  `apiGrantCondition`: a read condition outside the filter subset, an update/delete condition
  reading a variable an entry lacks, a create condition reading a relation the client writes, any
  condition on a single type or on the built-in user or media library. `apiPolymorphicReach`: a
  non-admin role reads or writes (creates or updates) a type with a polymorphic relation or inverse
  (its own, or a component's or zone's at any depth), with or without conditions anywhere — Strapi
  leaves a polymorphic list untouched when it can read none of its entries, a write's response is
  populated like a read, and a polymorphic link is written unchecked; and any `auth: false` action
  on a type with a polymorphic relation at any depth, whatever roles exist, none included.
  `apiRelationReach`: a relation from the built-in user or media library (its own, or an inverse
  onto it) reaches a type the role reads under a condition, since their plugins serve it; a role
  that reads the media library while a file's `related` entries reach a type it reads under a
  condition; a single type the role reads or writes reaches one, since its relation writes are not
  checked (a review showed a member with update alone on a single type link another member's private
  note and read it back in the response); a reach through a single type's media field (a file's
  `related`) counts too, which is conservative now that `checkedSingle` refuses a populate of
  `related` there, kept since no test shows that nothing else reaches through the file node on a
  single type; an `auth: false` create or update route on such a single type counts as the public
  role writing, which is conservative (Strapi strips an ordinary relation on such a route) but kept;
  or a role writes the built-in user or a single type whose mirrored relation changes entries of a
  type it does not update outright; or a restricted role writes, or an `auth: false` action opens
  for create or update, a single type with a media field (its own or an embedded component's), since
  Strapi's own single type controller links any stored file id there (Phase 95; file grants or not).
  A role that writes files was itself an error here (the upload API attached, replaced or deleted a
  file on any entry: seen on Strapi 5.48, a member attached a file to another member's private
  note); Phase 95 enforces the upload API and lifts it. `apiUserWrite`: a non-admin role may create
  or update the built-in user (no grant set of its own exempts it: another role may hold an endpoint
  or plugin service it lacks), since users-permissions' `PUT /api/users/:id` and `POST /api/users`
  set the role and password of any user from the body, so the caller could take any other role. An
  admin role's condition stays a downgrade (admin panel only). The admin-panel copy of a non-admin
  role cannot read `record.*`, so its condition there denies every entry: `conditionContext`
  (downgrade) says so, as the adapter already projects every role onto an admin role.
- **users-permissions.** A role whose grants on a type assign every user relation of it (since Phase
  122, whichever role's do) no longer gets `user.find` (nor the `userRelationWrite` gap). The
  bootstrap revokes every `api::` action it no longer grants and a `plugin::` action only when an
  earlier boot of it created that action for that role, as recorded in Strapi's core store
  (`strapi.store({ type: "plugin", name: "camis" })`, key `granted-plugin-actions`); an action
  Strapi or an administrator granted is never touched, even one camis also grants.
  The public role's registration actions and its IR grants are granted
  in one pass, so neither revokes the other. A role type the IR no longer has, found among those
  the record names, has every action camis granted it revoked and is dropped from the record; the
  role itself stays (users may hold it), and one already deleted is not created again.
- **CI.** `strapi-enforcement-boot` (pull requests touching `adapter-strapi` or `permissions`, and
  on demand) runs `scripts/enforcement-smoke.ts`: it boots the ownership fixture on Strapi 5 and
  sqlite, registers two accounts and moves them to the member role in the database, then checks
  over HTTP that another member's note is not listed, read, updated or deleted, a client-supplied
  owner is overridden, the member role has no `GET /api/users`, a tag's populate (`note`, `*`,
  with `fields`), relation filter and sort do not reach another member's note for a member or a
  guest, and connecting it is 403 and writes nothing; every list it reads must answer 200, each
  denied filter beside a positive control; two scoped relation filters in one request both apply;
  a file's `related` entries are refused; a member cannot take a tag pinned on another
  member's note nor pin one there; a `$not` around the note filter and a `$null` on the note
  relation are 400 while `$notNull` lists only tags with a readable note (`$null=false` the same,
  `$notNull=false` 400, as strings); a drafter, who reads only the notes no one owns (a
  null-literal condition), gets the same answer for a tag with no note as for one with another
  member's (`[note][id][$null]`, `[note][title][$null]`, and through the component), and a
  contributor, who reads tags but no note, has such a filter refused by Strapi's own query
  validation; a delete or update of alice's own note filtered by a right or a wrong guess at bob's
  is 400 alike and the note survives; and, with Strapi stopped, it loads the app
  (`scripts/content-api-routes.mjs`) and fails unless every content API route a role can reach is
  in `scripts/content-api-allowlist.json` with a reason (where it is enforced or why it is safe):
  a route is decided by its `config.auth.scope`, as users-permissions decides it, so every scope
  action of a route a role holds one of must be named, and its handler too where it differs; a
  route with no scope (a function handler) is open to any authenticated caller and one with
  `auth: false` to anyone, so each needs an entry of its own (`scripts/route-guard.ts`, with unit
  tests showing it fails on each). A route a Strapi version, plugin or grant adds is reviewed
  before it passes; it also checks that every documented query parameter passes and an unknown
  one, `publicationFilter` and `hasPublishedVersion` are 400; and a component's
  populate filter through its note matches another member's note for its owner only, a sort
  through it 400. Run locally against Strapi 5.48.0 before
  merge, it found two bugs the fake had hidden, each fixed test-first: the bootstrap's admin-panel
  permission without conditions crashed the boot on sqlite, and a refused relation write still
  created the entry, since Strapi's response helpers return nothing.

Known limits:
- MySQL compares strings under the column's collation, and its default collations ignore case (most
  also accents), where Ring 1 compares code points: a list, populate or relation filter on a string
  condition may let through rows Ring 1 would deny there (`user.email == "A@x"` matches `a@x`);
  entry checks (`findOne`, `update`, `delete`, linked entries) evaluate Ring 1 and are exact.
  Closing it needs a binary comparison (`BINARY col = ?`, or a `_bin` collation on those columns),
  which Strapi's filter syntax cannot express; it would mean a raw-query path or a schema
  collation option, not attempted here. sqlite and Postgres compare exactly.
- A database seeded by an earlier camis version (before the core-store record) keeps a
  `user.find` it granted until it is removed by hand: the bootstrap cannot tell it from an
  administrator's.
- GraphQL (if a project adds the plugin) and a hand-written controller in `protected/` that
  replaces the generated one bypass the enforcement. A publish condition is not enforced apart from
  update's. Deleting an entry drops its links, which changes the entries at their other ends
  without asking for update on them.
- Localized types are covered by unit tests only: the boot job's fixture is not localized.
- camis emits a bidirectional `oneToMany` declared on its "one" side as the owning side, which
  Strapi refuses at boot; such a relation must be declared from its `manyToOne` side (as the
  fixture's `Tag.pinnedOn` is). Not changed here.
- The Filament target authorizes a create by role alone, so there a failing create condition is not
  refused. Stored dates compare as ISO strings; a `bigInteger` comes back from Strapi as a string,
  so a condition comparing one with a number denies on an entry while a list filter matches it.
- The Strapi surface the controllers use (core-controller prototype and `super`, `ctx.state`
  shape, document-service `find`/`findOne`/`create`/`update` params, query-engine `findMany`
  `where`/`select`/`populate`, populate `filters` and zone `on`, relation `set`/`connect` syntax,
  `ctx.badRequest`, `strapi.store`) is exercised by the unit tests against a fake; the scoped
  queries themselves run on Strapi's own `@strapi/database` 5.48 over sqlite in
  `runtime/engine.test.ts` (hand-written models of the fixture's types, a repeatable component's
  `_cmps` join table included; REST parameters mapped to the engine's by hand); the boot job
  covers on a real Strapi only the paths it names (sqlite; one repeatable component; no zones,
  nested or dotted populate, locales, drafts, unowned rows, MySQL or Postgres).

Exit: `record-filter.test.ts`; `api-enforcement.test.ts` (rules, per-type filters, defaults, holders
including localizations and media, relation writes, open actions, every error gap, two built-in user
types and two built-in file types); `runtime/api-conditions.test.ts` (populate normalisation and
scoping, filter scoping and lifting, sort refusal, a filter on a relation the graph does not walk,
whatever its value, and a sort through one, component populate filters, `$not` refusal, a relation's
own operators, localizations, a file's related entries, open routes, relation refs, write plans,
prototype role names); `runtime/engine.test.ts` (the scoped queries on Strapi's query engine and
sqlite: a right guess at an unreadable title answers as a wrong one for relation filters, NULL-owner
rows, two relation filters, populate filters, a component's populate filters and `$not` shapes,
which are refused; a relation's own operators, string booleans included; no linked entry answering
as an unreadable one for every NULL-satisfied shape); `enforcement-behaviour.test.ts` (the emitted
modules against a fake core controller, document service and query engine: another member's note is
not listed, read, updated or deleted, a client filter cannot widen the list, an owner is assigned on
create and kept on update, draft/published rows that disagree, non-object data, a create condition
with a default, a guest create, populate/filter/sort/connect through a tag, a category's notes
connected, disconnected or replaced, a pinned tag taken, a file's related entries, reviewer 403,
guest, admin, token (a custom token's 403 on every served action, the single type's find, update and
delete included), unknown and prototype-named roles, roleless session);
`enforcement-compile.test.ts`; `bootstrap-revoke.test.ts`; `content-api-allowlist.test.ts` (every
action camis grants is allowlisted); `scripts/route-guard.test.ts`; `project.test.ts`; goldens under
`__golden__/ownership/`, idempotent; the `strapi-enforcement-boot` CI job.

## Phase 95 — the upload API decides on the entries it changes (`adapter-strapi`)

**Goal:** a role the rules restrict may hold the file grants (`plugin::upload.content-api.upload`,
`destroy`) without reaching entries it may not change: Phase 94 failed the build for it, since
Strapi 5.48's upload plugin attaches, replaces and deletes files on any entry unchecked.

Built from the plugin's source (`controllers/content-api.js`, `services/upload.js`,
`utils/mime-validation.js`) and the database layer's media handling (`entity-manager` `toAssocs`):

- **The uploader.** The content API passes no user to the upload service, so a file's `createdBy`
  (an admin user) is empty for every users-permissions caller and cannot tie a file to one. The
  generated `src/extensions/upload/strapi-server.ts` adds a private integer attribute
  `camisUploader` (not configurable) to the plugin's file and records the session user's id on
  every file an upload with a session creates (a replace keeps its file and uploader). Private, the
  content API never returns it and drops it from filters, sorts and fields; the upload body's
  `fileInfo` is validated `noUnknown` and the plugin builds the stored file from named fields, so no
  client sets it. A guest's or API token's upload records none.
- **The controller.** The extension puts `enforcedUpload`
  (`src/permissions/api-upload-controller.ts`) over the plugin's `content-api` controller factory,
  deciding `find` and `findOne` (no populate of a file's `related` entries, in any form or depth:
  `populatesRelated`, the check the entry controllers run under a media field) and `upload` and
  `destroy` first for a caller the rules restrict (a session's role, the public role without one);
  an admin role and a full-access or read-only API token pass, a custom token is refused (403) on
  all four (Phase 94, **API tokens**), and a session whose role was not loaded is 403. Every refusal
  comes before the plugin stores, replaces or deletes a file. The extension is emitted wherever the
  rules restrict anyone (a non-admin role or an open route), since a custom token may hold the
  upload API's scopes whatever the roles and must meet the refusal; `camisUploader` only once a
  restricted role writes files.
- **`POST /api/upload`** (the decisions are `src/permissions/api-uploads.ts`, pure):
  - Query parameters other than `id` and body fields other than `fileInfo`, `ref`, `refId` and
    `field` are 400: the upload keeps every other field as a meta of the stored file (`path` among
    them), and `folder`, `source` or a text field named `files` are no part of the documented API.
  - `ref`, `refId` and `field` come together or not at all (Strapi ignores a partial set; here it
    is 400), each a single non-empty value (a repeated multipart field arrives as an array: 400),
    `refId` a positive row id, as a number or plain digits: Strapi stores it in the link as the
    row id, so a documentId is 400 rather than a broken link.
  - The attach names a content type's own media field: `ref` must be a content type of the
    project with a media field and `field` one of its top-level media attributes, else 403. A
    component's uid is refused (its rows belong to the entry holding them, which the upload does
    not name), as is a plugin's type, a non-media attribute, a component attribute and a dotted
    path. Then the entry: its row is loaded by id, then every row of its document, and the caller
    must hold update on all of them (a type with rules by its Ring 1 verdict; any other content
    type, a single type included, by the roles holding update outright). An entry that does not
    exist is 403 too, so the answer tells nothing of what exists.
  - With no `ref` the file is stored unattached, owned by its uploader.
- **`POST /api/upload?id=`** (a replace with a file, an info update without) **and
  `DELETE /api/upload/files/:id`**: the file is loaded with its `related` entries; the caller must
  hold update on every entry it is attached to (a component's row, or an entry of a type the
  checks do not know, refuses), or, when it is attached to none, have uploaded it. A missing file,
  a malformed id, or `ref`/`refId`/`field` beside `id` is refused (403, 400, 400). An unattached
  file uploaded through the admin panel or by a guest has no uploader and no restricted caller
  may change it.
- **Linking a stored file through an entry write** (`{ avatar: 12 }`): the enforced controller
  walks the data's media fields at any depth of its components and dynamic zones and refuses (403)
  a file the caller neither uploaded nor finds on an entry it may update. A media item is a row id
  (a number or plain digits) or `{ id }` and nothing else: the database layer writes media links
  straight into `files_related_mph` as `{ file_id, related_id, related_type, field, order,
  ...item.__pivot }`, so a `__pivot` (or any other key, `position` included) would override the
  file, entry or type linked; it is 400, as is a value outside a row id, a list of them, or a
  `connect`/`set`/`disconnect` object (`options` carrying `strict` alone). Every collection type
  with a media field (its own or an embedded component's) that a restricted role creates or
  updates, or the router opens for create or update, is served by the enforced controller for
  this, with no rules of its own if it has none, **whether or not any role writes files**: Strapi
  links any stored file id through an entry write with no upload grant at all.
- **Who may link and who may change a file.** Link (an entry write naming the file): the caller
  uploaded it, or it is attached to an entry the caller may update. Change (`?id=` replace or info
  update, delete): the caller uploaded it, or it is attached and the caller may update every entry
  it is attached to. Neither can be abused: a reader cannot take a file it only sees (read no
  longer suffices, so it cannot attach another's file to its own entry and then, as an updater of
  every entry the file is on, replace or delete it); a file one member attaches to a shared entry
  stays that member's to replace or delete, and a co-updater of that entry may link it elsewhere
  only as far as it already controls the file through the entry. Linking adds an entry to the
  file, so a non-uploader who links a file on entry A to its entry B can change it only if it
  also updates A, as before. The uploader always keeps its own file, wherever it is attached:
  others linking it cannot lock its owner out.
- **Without file grants.** When no restricted role writes files the upload extension is still
  emitted wherever the rules restrict anyone, with no `camisUploader`, and when none writes them no
  `camisUploader` exists (`TABLES.uploads.uploaderRecorded: false`): no file has an uploader, so a
  link or change is decided on the entry rule alone, and an unattached file cannot be linked by a
  restricted caller (the media checks and tables are still emitted).
- **What stays.** `GET /api/upload/files` and `/files/:id` answer as the plugin does once the
  populate is checked (a populate of `related` is 400 for every restricted caller, conditions or
  not: Strapi returns the list whole when it can read none of its entries); reading the media
  library while a file's `related` entries reach a type read under a condition stays an
  `apiRelationReach` error (Phase 94), and the files a role lists are not scoped by uploader. The
  upload, replace, info update and delete answers populate nothing from the query. Reads
  of media through an entry are unchanged and a populate of `related` is still refused. A single
  type with a media field that a restricted role creates or updates, or that `publicApiActions`
  opens for create or update (located as "anyone (an auth: false route)"), is an
  `apiRelationReach` error, file grants or not: Strapi's own single type controller links any
  stored file id there. The extension is emitted wherever the rules restrict anyone; the media
  checks whenever a restricted role or an open action writes a media field.
- **Tables.** `TABLES.uploads` (`api-upload-enforcement.ts`, `projectUploads`): the admin roles;
  every content type and component with a media field at some depth (its media attributes, and
  the component or zone attributes leading to one); each content type's outright readers and
  updaters; `uploaderRecorded`. `TABLES.shapes` (`api-shapes.ts`): each served type's and
  embedded component's attributes and how each is written (scalar, relation, polymorphic, media,
  component, zone), for the body check of Phase 94.
- **CI.** `strapi-enforcement-boot` now also checks, with members holding File create and delete:
  an upload to the member's own note is 201 and attached, with the member recorded as uploader; an
  upload to another member's note, to a note that does not exist, to a component's uid and to a
  non-media field is 403, with a documentId `refId` or a `path` 400, and none stores a file nor
  attaches one to the other note; a replace, an info update and a delete of a file on another
  member's note, and a delete of another member's unattached file, are 403 and the file stays
  attached; linking another member's file by id in a note create or update is 403; the member's
  own upload links to her note, and is replaced and deleted there, and a member deletes his own
  unattached file. The content API allowlist names `upload` and `destroy` with where they are
  enforced. Added with the review fixes: a media `connect` item whose `__pivot` names another
  `file_id` or `related_id`, and a media `set` item with a `__pivot` on create, are 400 and
  `files_related_mph` is unchanged (the other member's file stays off the note); a relation
  `connect` item whose `__pivot` names another `note_id` is 400 and the join table is unchanged,
  while the plain connect is 201; a reviewer who reads but does not update the note holding a
  file cannot link it (403) and still updates her own note; a reviewer's `set` of her own note,
  by documentId and by row id, on a category holding another member's note is 403 and the
  category keeps that note; on the fixture's single type (`Front`, which reviewers update), a
  relation `connect` item with a `__pivot` is 400 and links nothing, while a plain write is 200.
  Added with the fifth review round: the reviewer also reads the media library (File read): she
  lists it (200), and `?populate=related`, `=*`, `[0]=related.owner` on the list and `related`,
  `[related][populate]=*` and `[related][on][api::note.note]=true` on another member's file are
  400; generation checks that an IR with no roles fails the build for an open list of a type with a
  polymorphic relation and still serves the types leading to a media field, and that a role reading
  a polymorphic type with no condition anywhere fails it. The allowlist names `find` and `findOne`.

Known limits: the upload API is enforced for the content API only (GraphQL's upload mutations, if a
project adds the plugin, are not); an IR relation (not a media field) to the media library's type is
not supported: the schema names its target `api::file.file`, which Strapi does not define, and the
app fails to boot (`Metadata for "api::file.file" not found`); a file's uploader is recorded after
the plugin stores it, so a failure between the two leaves the file with none (no restricted caller
may then change it unattached).

Exit: `runtime/api-uploads.test.ts` (every request shape: fileInfo forms, refId as a row id, a
documentId, decimals, signs and arrays, partial and empty triples, `path`/`folder`/`source`/`files`,
`?id=` forms and beside a ref, unknown query parameters; the attach field; the caller; entry, change
and attach verdicts; media value forms, components and zones; `__pivot`, `position` and `options` in
media items; the link and change rules, with and without a recorded uploader);
`runtime/api-conditions.test.ts` (relation items, to-one and `set` writes, `writeShape` at every
depth); `runtime/engine.test.ts` (the real entity manager writes a `__pivot`-named entry into the
join row; camis refuses the body; every accepted relation value leaves the links `relationChange`
predicts); `enforcement-behaviour.test.ts` (a rule-less type served for the body check: writes pass,
a `__pivot` is 400, reads and deletes are Strapi's; the single type's update the same over Strapi's
single type controller, an admin role's and a token's passed on); `upload-behaviour.test.ts` (the
emitted extension and controllers against a fake upload plugin and query engine: nothing stored,
replaced or deleted on any refusal); `api-enforcement.test.ts` (the lifted error, the single type
error with and without file grants and for an open action, the tables, the media tables without file
grants, the shapes, the served types); `enforcement-golden.test.ts` (no extension without file
grants); goldens `api-conditions.ts.txt`, `api-controller.ts.txt`, `api-uploads.ts.txt`,
`api-upload-controller.ts.txt`, `upload.strapi-server.ts.txt`, idempotent; the boot job. Added with
the fifth review round: `upload-behaviour.test.ts` (a populate of `related` on `find` and `findOne`
is 400 in every form, string, list, dotted, `*`, object, `on`, nested under `folder`, for a member
and a guest, and the plugin reads nothing; other populates pass; a token and an admin role pass; a
session whose role was not loaded is 403); `api-enforcement.test.ts` (an unconditioned reader or
writer of a polymorphic relation or inverse at any depth fails the build, an admin and a role not
touching it do not; with no roles an open polymorphic type fails it, an open media type is served
with no `roles.json` and the skeleton's bootstrap, and nothing is emitted with no open route; a File
reader alone tables the uploads and emits the extension without `camisUploader`). Added with the
sixth review round: every token test uses Strapi 5.48's state (`src/__fixtures__/token-states.ts`:
`content-api-token`, `credentials.type`); `runtime/api-conditions.test.ts` (each token type's
caller, the old name and an unknown type refused, a custom token's polymorphic and `related`
populates refused and its other populates and filters passed as sent, a role's polymorphic populate
refused); `enforcement-behaviour.test.ts` and `upload-behaviour.test.ts` (full-access and read-only
pass, custom refused on find, findOne, create, a deep populate, the single type and the upload API's
reads); `api-enforcement.test.ts` (a polymorphic type no role reaches is served with every type
leading to it, not where the rules restrict no one); the boot job creates real tokens (full-access,
read-only, custom) and checks the strategy name against the installed Strapi. Added with the seventh
review round: a custom token is refused (403) on every action of every served type, the single type
and the upload API (`enforcement-behaviour.test.ts`, `upload-behaviour.test.ts`,
`runtime/api-conditions.test.ts`, which no longer has a custom-token populate walk); a populate
through the built-in user is walked and one beneath an attribute the graph does not know is refused,
for a role and a guest (`runtime/api-conditions.test.ts`); the user is a reach graph node and a type
reaching through it is served (`api-enforcement.test.ts`); roles without any condition still emit
`src/permissions/conditions.ts`, and every relative import of the bootstrap names an emitted file
(`api-enforcement.test.ts`; such a project failed to boot with "Cannot find module
'./permissions/conditions'"); the boot job's custom token gets 403, with the message, on
`/api/notes`, `/api/front` and `/api/upload/files`.

## Phase 96 — credential routes and the refresh cookie hardened (`adapter-filament`, `adapter-strapi`)

**Goal:** the strapi-php target answers Strapi's sign-in routes without the weaknesses Strapi 5.48
ships with, keeping every Strapi client that sends its tokens in the body or the `Authorization`
header working unchanged.

- **Throttling.** `/auth/refresh`, `/auth/change-password` (Strapi rate-limits it too) and
  `GET /auth/{provider}/callback` join the credential throttle. For provider `local` that route
  is Strapi's password login (`auth.callback`), which Strapi leaves without its rate limit; camis
  keeps the route but never checks a password unthrottled. Each group of credential routes
  (sign-in, register, recovery, password-reset, confirmation, provider, refresh, password-change)
  takes turns of a bucket of its own in `StrapiRateLimits`, through the `StrapiThrottle` route
  middleware, so a flood of one never locks out another; refresh has its own rate
  (`CAMIS_REFRESH_THROTTLE_PER_MINUTE`, 60). Sign-in, recovery mail and confirmation mail count per
  client address and the name given (a 32-character SHA-256 prefix of the trimmed, lower-cased
  identifier or email, never raw body text in a key), so neither a guesser at one account nor a
  foreign client sharing an office's address locks another account out, under a per-address
  ceiling across every name given (`CAMIS_AUTH_ADDRESS_THROTTLE_PER_MINUTE`, 50, never below the
  credential rate). The controller takes a named turn (`StrapiRateLimits::refuseNamed`) with the
  very value it looked the account up by, and the limiter reads no request field, so a query
  string or another content type cannot split the key. A name counts in one bucket, its folded
  form's (NFKD, marks stripped, case-folded), taken before the lookup: nothing the lookup finds
  bears on the turn, since a bucket per account would tell a caller that an account exists, or
  that a username and an email are one account. An account's other names, and names a collation
  matches that folding keeps apart, are bounded by the per-address ceiling. Every auth and user
  field cast to a string is checked to be one first (yup's `string()`), so an array answers
  ValidationError, and an identifier longer than the 255-character name columns is refused as a
  wrong one before folding or lookup. Strapi keys `/auth/local` by address alone
  (GHSA-7mqx-wwh4-f9fw, so a varied `email` cannot split its key); the ceiling is what bounds a guesser varying the identifier here.
  Refresh is counted in `SessionController` and only when it fails, and once full refuses only
  failures: a foreign page firing cookie refreshes from a visitor's browser never stops a valid
  refresh, though the visitor's own failing refresh may then answer 429 rather than
  401. A refresh token is a random 128-bit id and 256-bit secret, so it is its length,
  not the throttle, that bounds guessing; the throttle bounds the work failures cost. The decision is the count `RateLimiter::hit()` returns, so parallel requests
  cannot all pass one check. A password change counts per account: `StrapiThrottle` is not
  Laravel's `ThrottleRequests`, which the priority sort runs before every unprioritised route
  middleware, so it runs where the route lists it, after the session's credentials there. Only a
  password change counts per account: GraphQL's sign-in, registration and
  recovery mutations take a caller's session as Strapi's do (`auth: false`), so counting them per
  account would give every account whose token a caller sends a fresh bucket for its address. The
  GraphQL mutations take turns of the same buckets, so REST and GraphQL count one password-change
  total. A throttled REST request answers Strapi's `RateLimitError`, as GraphQL does. Rates are read per request, not baked into cached routes. A throttled
  answer keeps its `Retry-After`: `StrapiErrors` now carries an HTTP exception's headers onto the
  envelope. Behind an untrusted proxy every client shares the proxy's address; DEPLOY.md says how
  to trust it, which the generated app leaves to the deployment.
- **CORS.** `config/cors.php` allows credentials only for origins listed in `CAMIS_CORS_ORIGIN`,
  never with `*` (Strapi echoes any origin with credentials, so any site could refresh a visitor's
  cookie session and read the access token). `X-Requested-With` and `x-strapi-refresh-cookie` are
  allowed and `Retry-After` exposed by default. This reverses the Phase 50-era default for a
  cookie client on another origin, which now needs its origin listed.
- **The refresh cookie.** On `/auth/refresh` the cookie is taken only from the app's own origin, a
  CORS origin allowed credentials, or a request without an `Origin` carrying `X-Requested-With` or
  `x-strapi-refresh-cookie`; otherwise 403 `ForbiddenError`. Logout needs the access token, so the
  cookie is never its only credential; it ends the access token's own session (not the cookie's,
  which may be another tab's newer sign-in) and clears the cookie only when the cookie named a
  session it ended, with the attributes the cookie was set with. An access token that names no
  session (one issued before refresh mode), or whose session row is already swept, revokes itself
  alone. The provider routes encrypt
  their cookies through `StrapiEncryptCookies`, which leaves the refresh cookie a provider sign-in
  sets as `/auth/refresh` reads it. The cookie defaults to `Secure` (`false` honoured only with
  `APP_ENV=local`), `SameSite=Strict`, `Path=/api/auth`, and a lifetime equal to what its
  session's absolute lifespan has left (the expiry the session was issued with, never a second
  read; without one, the browser session), where Strapi sets `lax`, Secure in production only, `/`
  and a browser-session cookie. Body mode stays the default (`CAMIS_SESSIONS_HTTP_ONLY=false`), as
  in Strapi: turning the cookie on by default would drop `refreshToken` from every login body.
- **Account existence.** `CAMIS_AUTH_HIDE_ACCOUNT_EXISTENCE` (on by default, a deliberate
  departure from Strapi, which names a taken or confirmed account) hides whether an account
  exists. With email confirmation on, registration answers a new and a taken address or username
  alike (200 `{email, sent: true}`, one password hash on each path) and tells the address by mail
  (`account_emails`: confirmation for a new account, a notice for a registered address or taken
  username); the confirmation resend answers every address `{email, sent: true}` and mails only a
  pending account. Sign-in always checks one password hash (`StrapiUsers::passwordMatches`, against
  a cached stand-in hash when no account or password matches), whatever the setting, since that
  changes no answer. Account mail goes after the answer through `StrapiUsers::later`, drained once
  per application in `terminating` (no queue needed; fastcgi_finish_request finishes the response
  first under PHP-FPM or LiteSpeed, not under mod_php or `artisan serve`), and a failed mail is
  logged, not answered. Without confirmation registration cannot be uniform, since a new account
  gets its token at once; DEPLOY.md recommends confirmation on. What stays distinguishable: the
  insert on a new registration, the blocked and unconfirmed errors after a correct password (as in
  Strapi), a stored hash of another cost, and mail time without fastcgi_finish_request. `false`
  restores Strapi's answers; the CI auth vectors run with it, as they record Strapi's.
- **Account existence, second pass.** With accounts hidden a username that is an email address
  other than the one registering is refused before any lookup (Strapi looks a username up as an
  email too, so it would tell its registrant whether that address has an account); a taken address
  and a taken username get one notice (`account_emails.registration_attempted`) that names
  neither. A registrant using their own address can still tell a taken username from the notice
  arriving instead of a confirmation, which unique usernames make inherent. Each kind of mail a
  caller can aim (registration notice, confirmation resend, recovery) goes to one address at most
  `CAMIS_ACCOUNT_MAIL_PER_HOUR` (3, a burst so a stranger cannot spend an owner's only mail) times
  an hour, keyed by the folded recipient through the throttles' limiter (`StrapiRateLimits::mailable`)
  and counted where the mail is sent, so a skipped mail changes neither answer nor time. The count
  is atomic on the `database` (Laravel's default), `redis` and `memcached` cache stores, not on
  `file`; DEPLOY.md says so rather than locking around the file store's count. The email-shaped
  username rule reads folded names, since MySQL's collation reads a fullwidth or small "@" as "@";
  the taken check still runs through the collation, which DEPLOY.md records. An insert that loses a race for its name (a unique
  violation inside its own savepoint) is a taken name: the notice when hidden, Strapi's taken error
  otherwise, never "Validation failed". GraphQL's `register`, whose payload's user is non-null,
  answers a hidden registration with `ConfirmationPendingError` (`STRAPI_CONFIRMATION_PENDING_ERROR`)
  for every address; its `login` and `forgotPassword` run REST's controllers and so its protections.
- **Hashes.** `StrapiHashes` reads Strapi's bcryptjs `$2a$`/`$2b$` as PHP's `$2y$`: the users and
  admin imports store it rewritten, and a hash stored by an earlier import is read rewritten. A
  stored hash the configured hasher refuses (another `HASH_DRIVER`'s, or not a hash) fails as a
  wrong password, checked against the stand-in so it takes as long, and is logged with the
  account's kind and id once an hour per account, where it answered 500. `StrapiHashes::matches`
  holds the one-check rule, and the rehash of a matched password of another cost, for every
  sign-in: users, Strapi's `POST /admin/login` (which returned before any hash check for an unknown
  email) and the admin panel, whose guard's accounts go through `CamisAdminUserProvider` (an unknown
  email gets the stand-in check in `retrieveByCredentials`, since the session guard checks no
  password for an account it did not find). `CamisAuthServiceProvider` swaps the guard's provider
  driver and defines it as the auth manager resolves, both at register time, so a provider that
  resolves the guard while it boots finds it; the scaffold lists it in `bootstrap/providers.php`
  after the panel's entry in whatever form that has (indent, line ending, backslash, comma),
  guarded by the class existing; `config/auth.php` keeps Laravel's driver, so an app not yet
  listing it signs in as before. Laravel's `make:provider` and `make:filament-panel` rewrite that
  file and drop the guarded line before a first build, so `camis build` warns, with the line to
  add, while a Filament app's file does not list it. `StrapiHashes` is emitted with the admin guard, so every layout that has one has it.
  The Strapi storage layout keeps its `password_verify` sign-in, which reads `$2a$` and never
  throws, and has no admin guard. An imported (cost 10) account stops being told apart by timing
  once it has signed in; DEPLOY.md gives `BCRYPT_ROUNDS=10` as the immediate fix and its cost.
- **JSON bodies.** Every auth write and `POST /graphql` takes its body only as JSON
  (`StrapiJsonBody`): another type, a form included, answers 415 `UnsupportedMediaTypeError`
  before the body is read or a throttle turn taken, since Laravel's `json()` decodes a text/plain
  body a foreign page posts with no preflight. Strapi parses forms; refusing them is deliberate. A
  form type, or fields and files PHP has already parsed from a form, count as a body; an empty body
  passes. The scaffold lists `StrapiJsonBody` ahead of Laravel's `ThrottleRequests` in the middleware
  priority (`bootstrap/app.php`), which otherwise sorts the throttle first in the variant without
  users-permissions. The Strapi storage layout now emits the middleware its routes name.
- **Token lifetime.** In refresh mode the answers that issue an access token add `expiresIn`, its
  lifetime in seconds (`CAMIS_ACCESS_TOKEN_LIFESPAN`), a field Strapi 5.48 lacks (its controllers
  answer `jwt` and `refreshToken` only); the auth vectors leave it out of the comparison.
  `SANCTUM_TOKEN_EXPIRATION`, which DEPLOY.md claimed bounded token lifetime, is read by nothing:
  the docs now name `CAMIS_JWT_LIFESPAN` and `CAMIS_ACCESS_TOKEN_LIFESPAN`, set per token, and say
  to leave Sanctum's `expiration` null, a global cap by age that would cut those lifetimes short;
  wiring it would add a second, conflicting knob.
- **Assigned fields.** A field a grant assigns (`assign: { owner: "user.id" }`) has no rule of its
  own (`entityRules` skips it), so a create that leaves out a required assigned relation is filled
  by the grant rather than refused "owner must be defined"; the client's value is still never taken.
  `PUT /users` validates `role` as a single id (`true` was taken as one).
- **Import.** A strapi::cors allowing credentials for any origin (its defaults among them, and an
  origin read from a variable without a fallback, unset where the variable is) is a
  `corsCredentialsAnyOrigin` capability gap, since the app answers `*` without credentials.
- **Docs.** DEPLOY.md gains a CORS and a Sign-in sessions section with an upgrade list;
  `deployment.env` notes that credentials go to listed origins only.

**Tests:** `cors.test.ts` evaluates `config/cors.php` under PHP for each env contract;
`sessions.test.ts`, `oauth.test.ts`, `auth.test.ts`, `users-permissions.test.ts` and
`generate-strapi.test.ts` pin the routes and runtime; `scripts/php/AuthSecurityTest.php` (CI, with
low rates set per test) exercises each bucket on its own, sign-in per identifier and the address
ceiling, a foreign page's refreshes leaving the victim's valid refresh, a password change from changing addresses,
`Retry-After`, preflights, the refused and accepted cookie refreshes, the cookie's attributes and
lifetime, logout with another tab's cookie and after its session row is swept, registration and
the confirmation resend answering every address alike with the mail each address gets, one hash
check per sign-in (a counting hasher) and its timing against a wrong password, mail sent after
`RequestHandled`, 415 for text/plain, form and multipart bodies on every auth write, `expiresIn`
and the token's actual expiry, `PUT /users` role ids, imported `$2a$` and unverifiable hashes (another
driver's included) answering as no account, the rehash at sign-in, email-shaped usernames refused
alike, one notice text, the per-recipient mail bound, a registration losing a race (an existing
account hidden from the check), GraphQL registration, login and recovery, parsed forms refused, and
a refused body taking no turn of Laravel's throttle; `AuthorRoleTest.php` creates and
updates an owned entry without, and against, the assigned owner; `GraphqlTest.php` counts REST and GraphQL password
changes together; `deployment-settings.test.ts` the import gap.

---

## Phase 96 — the Strapi target boots with any mix of conditions (`adapter-strapi`)

A generated Strapi project with roles did not boot on a fresh database (issue #102):

- An admin permission with no condition has no `conditions` key, and Strapi 5's query engine
  binds that json column unserialised, which sqlite refuses (`SQLite3 can only bind numbers,
  strings, bigints, buffers, and null`). The bootstrap now creates each admin permission with
  `conditions: []` beneath its own.
- `src/index.ts` imported `./permissions/conditions` even when no grant carried a condition and
  the module was not emitted. The bootstrap now imports and registers the conditions module only
  with it (`permissionsIndexTs(withConditions)`), so a project with conditions emits the same
  bootstrap as before, and one without emits no Ring 1 runtime it never runs.

The bootstrap still creates its admin permissions again on every start (issue #100).

Exit: `bootstrap-boot.test.ts` (every module the bootstrap imports is emitted; the bootstrap runs
against a query engine that refuses an absent `conditions`, for a project with no condition and
one with conditions on some grants only; the golden of a bootstrap without conditions), which run
on every pull request. The boot smoke (`pnpm --filter @camis/adapter-strapi smoke`) boots both
notes projects on fresh sqlite databases besides the blog, and reads their public notes (200); it
runs by hand, or in the `strapi-boot-smoke` workflow, which runs nightly or when dispatched, not on
pull requests.

---

## Phase 97 — field names a target keeps for itself (`ir-core`, `strapi-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`, `cli`)

The IR accepted fields named `publishedAt` and `updatedAt`, the Strapi target emitted them, and
Strapi then overwrote the one and refused writes naming the other (`Invalid key updatedAt`), with
no gap reported (issue #103).

- **Where the rule lives.** Only `id` is kept by every target, and it stays an IR rule
  (`reserved_field_name`). The other names are one target's concept, so the adapter that owns the
  name reports it: an `error`-severity `reservedFieldName` gap, located at the content type (or
  component) and the field, so `camis generate`/`camis build` stop before writing. A relation's
  inverse is located on the type it lands on, by its name there; a field is reported once for each
  name the target keeps however many of its names (a key and its key column) map onto it, and its
  inverse apart, likewise once however many of its names map onto one (the message says the name
  the target maps it to, where that is not its own), so `updatedBy` with inverse `updatedBy` is
  reported on both types. `ir-core`'s
  `reservedNameGaps(doc, target, reserved, namesOf, options)` walks the fields; each target says how
  it maps a field's names and which it keeps, and whether a built-in type's own fields are checked
  (`builtins`): Strapi and Filament map a built-in type onto a model of their own (users-permissions'
  user, the host app's `users` or Strapi's `up_users`) and generate nothing from its own fields,
  while Express emits it as a plain table with the same timestamps, so only Express checks them.
  A built-in type's relations' inverses are checked on every target: they land on the related
  type, which each generates (`User.notes` with inverse `createdBy` is a second `created_by_id` on
  the Filament Strapi API style's `notes`, and an inverse `publishedAt` overwrites Strapi's key).
- **Strapi** (`@camis/strapi-schema`'s `STRAPI_RESERVED_NAMES`, `strapiReservedNameGaps`). What
  camis refuses: the keys of the entry itself, `documentId`, `createdAt`, `updatedAt`,
  `publishedAt`, `createdBy`, `updatedBy`, `locale`, `localizations`, and the
  `created_by_id`/`updated_by_id` key columns; Strapi's discriminator keys `__component` (which a
  dynamic zone item's component goes by on the wire, beside the item's own keys) and
  `__contentType`, which only an API key can spell (camis's own rule, since they are keys on the
  wire: Strapi's builder snake_cases a name before comparing it, which strips the leading
  underscores, so it does not refuse them); and any name with Strapi's `strapi`, `_strapi`
  or `__strapi` prefix (`strapi_stage`, `strapi_assignee` are its own columns). Names are compared
  snake_cased as Strapi's Content-Type Builder compares attribute names, so an API key
  `published_at` or `PublishedAt` is caught. A field's API key, a relation's inverse (Strapi adds it
  to the related type) and a component's field (the builder refuses it there too) are checked. What
  Strapi's builder additionally refuses, and camis lets through: `status` (since 5.48), `meta` and
  `entry_id`, which are not keys of an entry (`meta` sits beside `data` in a response), so such a
  field reads and writes as it should, and Strapi only warns of `status` when it boots; the blog
  fixtures keep a `status` and the catalogs a `meta`. Each decision is pinned by a test.
- **Embedded components.** A non-repeatable component's fields are flattened into the row holding
  it, as columns named by their path snake_cased and joined, so a field `created` holding a
  component with a field `at` is a column `created_at`, which a target may keep. With the walker's
  `columns` option a target says what a field's column is called by its path from its row, and an
  embedded field is reported located at the content type, the component and its field, with the
  path in the message. Such a column is checked against the names the target keeps, not a prefix
  it keeps, which is its own names' (on the Filament Strapi API style `Note.strapi` embedding a
  field `foo` is reported for the key `strapi`, not again as `strapi_foo`). A repeatable component, or a dynamic zone where the target keeps one as
  tables, is rows of a table of its own: the target names each item table it emits (`items`), with
  the names its rows keep, and an item's fields, its embedded components' included, are checked
  from the item's row, the path restarting there, located at the component and its field. A
  component's path is checked from no row of its own where the target keeps no table of its items:
  only embedded, `Note.seo` holding a Seo that embeds Stamp as `created` is `seo_created_at`.
- **Filament.** The Strapi API style answers Strapi's REST API, so it reports Strapi's names, and
  also a column of its own rows a field's column would repeat: a to-one relation named `document`
  keeps `document_id`. On the Laravel storage layout a one-to-many's key is a column of its
  target's rows, named by its inverse, so `Note.tags` with inverse `document` is a second
  `document_id` on `tags`, reported as the inverse on Tag; without an inverse it is named by the
  type holding the relation (a type `Document`'s is `document_id`), reported at the relation. A
  one-to-one's inverse keeps no column (the key is the owning side's), nor does a one-to-many to a
  built-in type, whose table the host app owns; the Strapi storage layout links either in a table
  of Strapi's. A to-one polymorphic relation, served only on the Strapi API style over Laravel
  storage, keeps its link's `<name>_id` and `<name>_type` on the entry's row (one named
  `document` keeps a second `document_id`); a to-many one keeps its links in a table of their own,
  and the IR keeps either out of a component. The Laravel API style reports `createdAt` and `updatedAt`, whose columns are
  Laravel's timestamps on every table, a component item's included. On the Laravel storage layout,
  in either API style, an embedded component's columns land on the entry's row, checked against
  the names above, and an item's fields' columns on its item table's rows, checked against that
  row's own: its timestamps. The item tables are those the generator plans (`childTableEmit` over
  `expandComponents`): a repeatable's, and on the Strapi API style only a repeatable's nested in an
  item and a dynamic zone member's (the Laravel API style keeps a zone in one column). On the
  Strapi API style a to-one relation inside a component is a key column, `created.by` being
  `created_by_id` (the entry's creator, not an item's: an item's row keeps none), and a media field
  is a column only without a media library: the Strapi API style keeps one, whose files a media
  field links, only when a content type has a media field of its own or a file type is declared,
  as `mediaPlan` decides. The Strapi storage layout keeps a component in a table of its own, as
  Strapi does.
- **Express** reports `createdAt` and `updatedAt` on a content type, a built-in one included (each
  table's timestamp columns), an embedded component's columns on the entry's table among them. A
  repeatable component's items are rows of a table without timestamps whose rows keep a key to
  their entry, `<type>_id` (`itemEntryKey`): an item's field whose column there, by its path from
  the item, is that key (`noteId` in `Note.items`) is reported, since Drizzle would keep one
  `note_id` and lose the foreign key.
- **Item tables' own columns.** On Filament's Laravel storage layout an item's row keeps, besides
  its timestamps, its key to the row holding it, `<type>_id` (`<parent model>_id` in a nested
  table, `note_items_id`), and a dynamic zone member's its place, `position` (on the Strapi API
  style, where a zone is tables); an item's field whose column repeats either is reported, located
  at the component and its field, with its place from the entry's type in the message (in
  `Note.items.sub`, a nested table's item; embedded in `Note.items.created`, an item's embedded
  component's field). A repeatable item's rows keep no `position`, and none keeps the entry's own
  columns (`document_id`, `created_by_id`).
- **Import.** A Strapi project's schema.json never carries these names (Strapi adds them itself and
  its builder refuses them), so it imports and generates as before. One edited by hand to carry one
  imports as it is, and generation reports it.

Exit: `reserved-names.test.ts` in `ir-core`, `strapi-schema`, `adapter-strapi` (with the import
cases), `adapter-filament` (both API styles) and `adapter-express`, each with its fixtures reporting
none; `generate.test.ts` in the CLI fails with a located message per name and writes nothing.

---

## Phase 98 — decimals state their digits (`ir-schema`, `ir-core`, `strapi-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`, `ai-authoring`)

A `decimal` could not state its precision or scale (issue #104): the Filament target migrated
`$table->decimal('value')`, Laravel's (8, 2), cast `decimal:2`, so 12345678901.123456 read back as
12345678901.12 on SQLite and overflowed MySQL and PostgreSQL; the Strapi target got Strapi's
decimal(10, 2), and a double on SQLite.

- **The IR.** A decimal takes `precision` and `scale`, both or neither (`invalid_decimal_digits`,
  located at the field's `precision` or `scale`). Bounds: precision 1 to 65, scale 0 to 30 and at
  most the precision. A `default`, `min` or `max` with more digits before the point than
  `precision - scale`, or a `default` with more after it than `scale`, is refused too, located at
  that key: MySQL and PostgreSQL refuse such a default when the table migrates. They are MySQL's DECIMAL's; PostgreSQL's NUMERIC takes 1000 digits and SQLite
  declares any, so MySQL's are what every database every target runs on takes. Both together,
  because the targets' defaults differ ((8, 2), (10, 2), Drizzle's), so a scale alone would mean a
  different precision per target, and a scale cannot be checked against a precision no one stated.
  Without them each target emits what it did before, byte for byte (every existing golden is
  unchanged). `ir-core`'s `decimalDigits`, `digitsBeyond`, `decimalsBeyond`, `beyondDouble` and
  `decimalsBeyondDouble` are what the targets share: `DOUBLE_DIGITS`, 15, is the significant digits
  of which a double keeps every decimal exactly (DBL_DIG), so on the JavaScript targets (Strapi,
  Express) a decimal of more digits must not pass through a number. Each target owns its own
  threshold where its runtime's numbers keep fewer.
- **Filament.** `$table->decimal('x', p, s)`, cast by `DecimalDigitsCast` (see Writing; Laravel
  12's decimal cast answers the column as a string at the scale through brick/math, but makes that
  string from what PDO reads: a PHP float where SQLite keeps a double). PHP writes a float with 14 significant digits
  (its `precision` setting), so `PHP_FLOAT_DIGITS`, 14, owned by `adapter-filament`, is its
  threshold: a (15, 5) decimal's 1234567890.12345 reads back from SQLite's double as
  1234567890.12350, while every (14, s) value round trips. A decimal of 15 digits or more is
  therefore `$table->string('x', p + 2)` on SQLite and DECIMAL elsewhere, chosen by the
  connection's driver when the migration runs (`Schema::getConnection()`), so one generated
  migration serves every database with no code change.
- **Writing.** SQLite's text column takes any string, so a value it stored verbatim (`" 12"`,
  `"1e5"`, more digits than the column states) broke every later read there while MySQL and
  PostgreSQL normalised or refused it. Every write of a decimal stating its digits now goes through
  `App\Support\DecimalDigits` (a static runtime file, emitted with the two below only for a project
  with such a decimal): a string or a JSON number (taken as `var_export`'s shortest digits, not
  PHP's 14-digit string of a float), trimmed, read only when it is ASCII digits with at most one
  point, an optional sign and an exponent of at most three digits, in at most 100 characters
  (brick/math writes out every zero an exponent stands for, so `1e100000000` would exhaust memory),
  parsed by brick/math, rounded half away from zero to the scale, as MySQL's DECIMAL and
  PostgreSQL's NUMERIC round what they store, and kept with exactly the scale's digits after the
  point, no exponent, no leading plus or zeros, `-0` as zero, so every database holds the same
  digits and a unique index sees 1.5 and 1.50 as one. The model casts such a decimal with
  `App\Casts\DecimalDigitsCast` (`DecimalDigitsCast::class.':p,s'` in place of `decimal:s`), so
  every write of a model's attributes through Eloquent (either API style, the admin, a seeder,
  `Model::create`, `save()`) stores that form, and one writing a value that is not a decimal, or
  has more digits before the point than `precision - scale` after rounding, gets a
  `ValidationException`; it reads back as the same string, and a stored value it cannot read is
  answered as stored, so one bad row cannot break a list. The APIs refuse such a value before the
  model sees it: Strapi's `ValidationError` (400) from the Strapi API style's serializers
  (`fromWire`), named by its full path, an item's index included (`["entries", "1", "amount"]`,
  `entries[1].amount must be ...`, as StrapiValidator names one; a zone's item by its place, which
  `StrapiZones` then passes its columns callback), and Laravel's 422 validation errors from the
  Laravel API style's controllers (`withDecimals`), as Laravel refuses any invalid field. A value
  StrapiValidator already refuses as not a number (`"abc"`) is refused there first, as before. The
  admin's form edits such a decimal as text (`TextInput` with `inputMode('decimal')`, not
  `->numeric()`, which makes the state a PHP float) with `App\Rules\DecimalDigitsRule`, so it shows
  a validation message for what the cast would refuse. A unique one is checked by
  `App\Rules\DecimalDigitsUniqueRule` (emitted only for a project with one) in place of Filament's
  `->unique()`, which compares the text as typed with the stored digits: on SQLite `1.5` typed
  beside a stored `1.500000` passed it and the unique index answered a 500, and MySQL compares a
  string with a DECIMAL as two doubles. The rule compares the value as it is stored, rounded to the
  scale (`DecimalDigits::canonical`), since that is what the unique index compares (`1.500004` typed
  beside a stored `1.50000` is that value), bound exactly as a filter binds it
  (`DecimalDigits::where`), against the table as Laravel's unique rule reads it, ignoring the
  record being edited, with Laravel's "has already been taken" message; a value the column cannot
  hold is `DecimalDigitsRule`'s to refuse. The rule is emitted only when a generated form checks it,
  so not, on the Strapi API style, for one whose only such decimal is in a draft-and-publish or
  localized type, whose form there leaves a unique field's rule out (the Laravel API style keeps
  one row per record and keeps the rule). The Strapi API style's unique check had the same flaw: it
  looked the value up as sent (yup's cast, a float), so a duplicate in another spelling (`1.5`
  beside a stored `1.50000` on SQLite, `1.500004` on PostgreSQL) reached the unique index and was
  answered with a bare 400 "Validation failed" with no details. For a project with a unique decimal
  stating its digits on the Laravel storage layout, its rule in the controller's `RULES` carries
  `digits` under `unique`, and `StrapiValidator` (patched only for such a project, at its anchors,
  as `StrapiImport` is) looks it up by the value as sent, rounded to the scale and bound through
  `DecimalDigits::where`, in the entry's row or its items' rows alike, answering Strapi's "This
  attribute must be unique". The archive import writes
  rows with the query builder, past every cast: its transfer map carries such a decimal's `digits`,
  and `StrapiImport` (patched only for a project with one, at the three lines that write a column,
  each to call `DecimalDigits::archived`) writes it as `DecimalDigits` keeps it and stops at one
  that does not fit, as it stops at any value its column cannot take (a located
  `RuntimeException`).
- **Filtering.** The Strapi API style's `StrapiQuery` cast every decimal filter value to a float,
  so `filters[balance][$eq]=12345678901.123456` matched nothing. A decimal stating its digits now
  carries them in its serializer's `FIELDS`, and `StrapiQuery` (emitted with this only for a
  project with such a decimal) compares `$eq`, `$ne`, `$in`, `$notIn`, the `$lt`/`$gt` family and
  `$between` (a value or a list given without an operator, and GraphQL's filters, too) through
  `DecimalDigits::where`, exactly and never rounding the filter's value: every value the column
  holds is a multiple of 10^-scale below 10^(precision - scale) in magnitude, so a value with more
  digits after the point than the scale is compared through the nearest such multiple (`$gt
  1.00005` on a (9, 4) column is `>= 1.0001`, `$lte 1.00005` is `<= 1.0000`), `$eq` and `$in` find
  nothing by it and `$ne` and `$notIn` every row with a value, and a value beyond every one the
  column holds decides the comparison alone; what is bound therefore always fits the column. A
  comparison decided without its value is still one SQL compares (`x = x` for every value, `x <> x`
  for none), so it is unknown for a row without a value, as any comparison is, and `$not` leaves
  that row out too. An item of `$in` or `$notIn` that is not a decimal equals none of the column's
  values, so the others are still compared exactly, and `$between` takes its first two values as
  its bounds. It is bound as a parameter, typed: `CAST(? AS DECIMAL(p, s))` on MySQL, which
  compares a DECIMAL with a string as two doubles (the column's own digits rather than DECIMAL(65,
  30), which keeps only 35 digits before the point where a column may keep 65), `CAST(? AS
  NUMERIC)` on PostgreSQL, and as text on SQLite, which compares it with the text column's
  canonical digits or gives it a numeric column's affinity. A value that is not a decimal (`abc`,
  or one past the length or exponent bound) is bound as it came, as every other number field's
  filter value is. On SQLite an equality finds nothing by it, while an ordering or negated
  comparison compares it as SQLite compares text with the column, as for every number field (`$lt
  abc` finds every row with a value). PostgreSQL refuses only a value it cannot read as NUMERIC
  (`abc`), which the Strapi API style answers with its 400 `ValidationError`, and compares one it
  can (`1e1000`). The admin list's search on such a column compares the same way.
- **The wire.** A JSON number of 17 significant digits is rounded by every JavaScript client, and
  PHP's `json_decode` reads it as a double too. The Laravel API style already answered every
  decimal as a string (its `decimal:N` cast), and keeps doing so. The Strapi API style answers a
  decimal of 15 digits or more as a string, over REST (`toWire`), GraphQL (`String`, filtered by
  `StringFilterInput`), the OpenAPI document (answered `string`, taken `string` or `number`) and
  the content manager's MCP tools (taken as either, and filtered by either, alone or in a list);
  every other decimal stays the number Strapi answers, so a project without such a decimal answers
  exactly as before. A client keeps every digit by sending the value as a string; the API takes
  either, but a JSON number has lost the digits a double does not keep before PHP reads it.
- **What Filament reports.** A `decimalPrecision` downgrade gap, located at the content type or
  component and the field, for each decimal of 15 digits or more on the Strapi API style: on SQLite
  a filter finds equal values exactly (every write keeps the canonical digits), but an ordering
  comparison or a sort compares its text, not numbers; an exact value is sent as a string; the
  admin list's number filters (Filament's `NumberConstraint`) compare it through a PHP float, as
  text on SQLite; and a data-transfer archive carries it as a number, as Strapi's archives do,
  rounded to 15 digits. On Strapi's storage layout the column is the one Strapi made, which SQLite
  keeps as a double that PHP reads back with 14 digits: the same gap says so. The Laravel API style
  neither filters nor sorts, so it reports none.
- **Strapi.** Strapi 5.48's database layer (the `@strapi/database` the repository's tests install)
  makes a decimal column decimal(10, 2) and then lays the attribute's `column` over it
  (`createColumn` spreads `attribute.column` last), and `@strapi/core` 5.48 (read from its published
  package, which the repository does not install) passes a scalar attribute to it unchanged and
  does not refuse unknown attribute keys; so a decimal stating its
  digits gets `"column": { "type": "decimal", "args": [p, s] }`. Strapi reads and writes every
  decimal as a JavaScript number whatever its column (the database layer's `NumberField` converts
  with `Number()` and lodash's `toNumber`, the REST API validates `z.number()`), so a decimal
  beyond a double is rounded to 15 significant digits on every database: a `decimalPrecision` gap,
  located. It is a downgrade, as `softDelete` and `privateField` are: the project generates and runs
  and the field keeps its 15 leading digits; an `error` is for what makes a target refuse or
  overwrite data outright (`reservedFieldName`). Within a double a decimal is exact: its column has
  the stated digits on MySQL and PostgreSQL, and SQLite's double keeps every value of 15 digits.
  Strapi's Content-Type Builder does not show `column`, so a type saved there loses it.
- **Express.** `decimal('x', { precision, scale })` on MySQL, `numeric('x', { precision, scale })`
  on PostgreSQL; SQLite takes no digits, so `numeric('x')`, or `text('x')` (its default as text) for
  a decimal beyond a double, whose digits a JavaScript number does not keep. Drizzle answers such a
  decimal as a string on every database; the generated admin shows and edits it with `TextField`
  and `TextInput`, since react-admin's `NumberField` and `NumberInput` parse it to a number. The
  generated list sorts rows in JavaScript, comparing such strings as text, and Express's JSON body
  parser reads a JSON number as a double: a `decimalPrecision` downgrade gap, located, says the list
  sorts it as text on every database and that an exact value is sent as a string.
- **Import.** The Strapi importer reads the digits back from `column`, so a generated schema
  round trips; column settings on a decimal that are not digits the IR takes are reported
  (`decimalColumn`, a downgrade) and the field imported without them. The AI authoring prompt says
  a decimal may state both.

Not covered: sorting, and the Express list's ordering, of a decimal stating no digits or within a
double is as it was (Drizzle answers every decimal as a string on MySQL and PostgreSQL, so the
Express list already compared those as text); on Strapi's storage layout only the writes changed,
the column staying Strapi's (its gap stands); a value StrapiValidator refuses as not a number, or
reads as an infinite one (`1e400`), still answers a 500 there, because its error carries NaN or
INF, which `json_encode` refuses (every number field, not only decimals); the admin list's number
filters compare through a float (the gap says so); a write past the model's cast keeps no
canonical form: `$model->increment()` or `decrement()`, an Eloquent or query-builder `update()`,
and any other write through the query builder than the import (the Content-Type Builder's column
conversion, `ColumnConversion`); a GraphQL filter's `in` or `notIn` list has no length bound
(REST's query string has PHP's `max_input_vars`, 1000), so a list of 50,000 decimals takes over a
second to compare. A unique field inside a dynamic zone's component gets the form's unique rule
(`DecimalDigitsUniqueRule`, like Filament's `->unique()` for every other type) checked against the
parent's model, whose table has no such column: saving that form fails on PostgreSQL (the column
does not exist), and SQLite, reading the unknown quoted name as text, lets duplicates through. The
Laravel API style checks no uniqueness before a write, for any unique field, so a duplicate still
reaches the unique index there. On Strapi's storage layout `StrapiValidator` compares a unique
value as sent, as before. Two items of one request are still compared with each other as sent,
not as stored, so `"7"` beside `"7.0"` in one repeatable passes where `"7"` twice is refused. The
patched `StrapiValidator`, like the patched `StrapiImport`, is not analysed by the
`runtime-phpstan` job, which analyses the static files only.

Exit: `fields.test.ts` and `parse.test.ts` in `ir-schema`; `decimals.test.ts` in `adapter-filament`
(goldens of both API styles' migrations, models, admin forms, the Laravel controller, the Strapi
serializer and the admin list's search; the 14-digit threshold; `DecimalDigits`, its cast and
rules, the unique rule in the form and when it is emitted, the unique check's `digits` in `RULES`,
the patched `StrapiValidator`'s golden and a missing anchor refused, and `StrapiQuery`'s exact
filter; the import's map, its patched
golden and a missing anchor refused; the paths a refusal names; GraphQL, OpenAPI and MCP; the
gaps), `adapter-strapi` (schema.json goldens, the gap, the round trip) and `adapter-express` (a
schema golden per dialect, the admin, the gap); `attributes.test.ts` in `strapi-schema` and the
importer. The round trip of 12345678901.123456 with precision 20 and scale 6 runs in CI on SQLite,
MySQL and PostgreSQL: on the Laravel API style in the `boot` job (the boot fixture's
`Article.balance`, written through the API and read back, then a value in exponent form kept at its
scale and one too long refused with a 422), on the Strapi API style in the `decimals` job (the
decimals fixture, `DecimalsTest`: REST and GraphQL round trips of (20, 6), (18, 2), (15, 5) and
(14, 4) decimals, every filter operator, filter values beyond the scale or the range compared
exactly, also under `$not`, a list's unreadable items skipped, values past the length or exponent
bound refused, writes kept at the scale or refused with their full path in a repeatable or a zone,
writes through the model's cast past the request's trimming, and the admin's form driven through
Livewire, a unique decimal checked as it is stored, rounded to the scale, in the form on create and
edit and over REST on create and update). `DecimalDigits.php`, the cast and the rules are
analysed by the `runtime-phpstan` job (`scripts/runtime-phpstan.sh` copies `src/php/` into its
app), in CI only. MySQL, and with it the `CAST(? AS DECIMAL(p, s))` comparison, runs only in CI;
SQLite and PostgreSQL also ran locally.

## Phase 99 — an explicit null clears a field on the Strapi API style (`adapter-filament`)

Issue #122: `fromWire` dropped every null column (`array_filter(..., $v !== null)`), which kept an
update that names a field as null from clearing it, though Strapi clears it. The filter was there
to tell a key the body leaves out (kept) from one it names; it did so by dropping both. The entry's
columns are now set only for the keys the payload names (`given`), so a null clears a column and a
missing key leaves it, and a null where a component sits clears every column of the component (as
Strapi deletes it). The entry's repeatables are read through the same `given`, so a null component
also names the repeatables inside it, whose items are then deleted rather than reappearing when the
component is next written. A component holding nothing but empty lists (a repeatable or a set of
files with no items) reads as null, as one with no value does (`nested`); any other value, an empty
json among them, and a link it holds (its foreign key, or a row of its link table) make it an
object, which populate then fills. A repeatable's items are written afresh on every write, where a
null is no value, so they keep the filter. A zone's item is read by the keys it names, as the entry
is (`named`): one kept by its id is cleared by a null, the items of a repeatable below a null
component in it with it, and keeps a key it leaves out; a new one stores a null as null. An update
reads the body before StrapiValidator checks it, so `fromWire` reads only a repeatable's items that
are objects, leaving the validator to refuse any other by its path (a 500 before).

Recorded from Strapi 5.48 on SQLite (a project with the same types), and followed where it differs
from the issue: a null on create is stored as null, not the field's default (the database layer
takes a default for a missing key only); a required field, a repeatable component and a dynamic
zone refuse null with Strapi's "must be a `type` type" error, the zone being the one case strapi-php
accepted (`StrapiValidator::zone`); a to-one or to-many link, a file and a set of files are unlinked
by null, an embedded component cleared with the items of the repeatables inside it, and a zone's
item kept by its id cleared by null as the entry is; unique, pattern and bounds do not run on null. A field a grant assigns stays the caller's: its relation is not read
from the body. A required single component refuses null on a create or an update ("must be a
`object` type"), and a create that leaves it out ("must be defined."), but on a draft write:
Strapi's notNil and notNull on it, whose object type check comes first, which the component's rule
now carries (`required`).

Exit: `serializer.test.ts` and `validation.test.ts` (goldens regenerated) and `NullClearsTest.php`
(the null-clears fixture, which holds an optional field of each scalar kind, a repeatable inside a
component, a required component and a draft-and-publish type holding one) in the `null-clears` job
on SQLite, MySQL and PostgreSQL. SQLite and PostgreSQL ran locally; MySQL runs only in CI.

Not done:

- Strapi replaces an embedded component that carries no id whole, so a missing key inside it
  becomes null there, where the Laravel storage layout keeps it.
- A draft write that sets a required field to null is answered with a generic 400 (the database's
  NOT NULL), where Strapi stores the null: the field's column is NOT NULL whether or not the type has
  drafts (`fields.ts`), and the validator lets a draft's null through. The gap was there before;
  clearing on update makes it reachable from an update too.
- The admin's MCP tools (`StrapiMcpContentManager::create` and `change`) write through `fromWire`
  without StrapiValidator, as before this phase. A null for a required field their input schema
  lets through (a json field, whose schema takes any value) now reaches its NOT NULL column and
  answers "Internal Server Error". Strapi refuses it on a type without drafts, its validator
  running, and stores it on a draft. Checking it needs the validator's rules, which live in each
  REST controller (`RULES`) and are not in `resources/strapi/mcp.json`; not done here.
- On the Strapi storage layout, a component sent as an object whose every value is null
  (`{"seo": {"headline": null}}`) is deleted, as `StrapiComponents::write` takes an all-null
  component for none, and the entry answers `seo: null`. Strapi writes an id-less component afresh,
  so it too loses the `summary` the body leaves out, but keeps a component row of nulls, which a
  Strapi reading the same database answers as an object of nulls. A component sent with its id is
  updated in place by Strapi, keeping the fields the body leaves out; `StrapiComponents` ignores
  the id and replaces it whole, for any write and not only one of nulls. Neither is fixed here:
  keeping the fields a body leaves out would part from Strapi for an id-less component, and the
  wire answers a component of nulls as null on both layouts (`nested`).

## Phase 100 — text columns sized by their bound (`adapter-kernel`, `adapter-filament`, `adapter-express`)

Issue #123: the Filament adapter migrated every `text` field as `$table->text(...)`, and the Express
target's MySQL schema used `text(...)`, whatever the field's `maxLength`; MySQL's TEXT holds 65,535
bytes, so a longer value failed the insert in strict mode. `textTier` (`adapter-kernel`) is neutral:
it picks the smallest of three tiers that holds `maxLength` characters at the worst case of four
bytes each, and the large tier for a text with no bound, as Strapi's longtext is, and for rich text
whatever its bound. Each adapter names its own columns: Filament `text`, `mediumText` and
`longText` (up to 16,383, 4,194,303 and 1,073,741,823 characters), on every database, as Laravel maps
all three to `text` on SQLite and PostgreSQL; Express `text`, `mediumtext` and `longtext` on MySQL
only. A bound the large tier cannot hold is a `textLength` capability gap from each adapter that
makes the column (Filament on the Laravel storage layout, Express on MySQL), the column staying
the large tier, which refuses a larger value in strict mode rather than truncating it.

The Strapi adapter reports no such gap: Strapi's database layer makes both `text` and `richtext`
a `longtext` whatever the bound (`@strapi/database` schema.js, checked in 5.48), so the column is
Strapi's, not camis's, and its validator enforces the bound.

Existing databases: a create-table migration that has run is not run again, so old `text` columns
stay; `packages/cli/README.md` ("Text columns") gives the hand-written change. On the Strapi API
style with the Content-Type Builder, `CamisSchemaSync::changeColumnTypes` compares recorded and
declared types; `ColumnConversion::sizeChange` makes a change between text sizes a no-op on SQLite
and PostgreSQL (one type there, so no table rebuild), a `->change()` on MySQL when it widens, and
a reported `kept` when it would narrow, which the sync never does on its own. On MySQL and
MariaDB the size compared is the live column's (`Schema::getColumnType`, information_schema's
`DATA_TYPE`: `tinytext`, `text`, `mediumtext`, `longtext`), not the recorded one: a `kept` record
would otherwise skip a later widening once the owner had narrowed the column by hand. What is
recorded is what the column has, and a failed widening reports and records the live type. The live size is
read only where the record is missing or a text type (`ColumnConversion::readsLiveSize`): MariaDB keeps
JSON as a LONGTEXT, so a recorded `json` column changed to text still goes through `convertColumn`. The
remaining gap: a column with no record whose live MariaDB type is JSON reads as a longText and is left
alone, as every unrecorded column is.

Limits, tracked in #126: string columns with a large `maxLength`, and targets that do not enforce
`maxLength` at all, are not covered (Phase 101 covers both).

The gap covers the column type only, not the server's or request's limits (MySQL's
`max_allowed_packet`, PostgreSQL's and SQLite's value limits, near 1 GB), which stop a value
before LONGTEXT's 4 GiB.

Exit: `text-size.test.ts` (kernel), `text-columns.test.ts` in each adapter (golden
`text-sizes/create_pages_table.php`; the Express gap on MySQL only), and in the `text-columns` job
on SQLite, MySQL and PostgreSQL, with the matrix database exported: `TextSizesTest.php` (the
text-sizes fixture, values past 64 KiB) and `TextSchemaSyncTest.php` (a real TEXT column widened and
a longText column kept past a refused narrowing (the guard's own message, also where narrowing would
succeed), a column narrowed by hand widened again, each with a value past 64 KiB read back, and
`sizeChange`'s decision). SQLite and PostgreSQL ran locally; MySQL runs only in CI.

## Phase 101 — string columns and maxLength on the write paths (`adapter-kernel`, `strapi-schema`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

Issue #126, found reviewing Phase 100. Before it:

| | no bound | `string` bound ≤ 255 | `string` bound > 255 | unique `string` bound > 673 | `maxLength` enforced |
|---|---|---|---|---|---|
| Filament (Laravel storage) | `string(c)`, VARCHAR(255) | VARCHAR(n) | VARCHAR(n): MySQL refuses the migration past 16,383 utf8mb4 characters, and a row past 65,535 bytes in all (one VARCHAR(16,383) with an id already is); PostgreSQL past 10,485,760 | the unique index refuses the migration on MySQL (3,072 bytes); PostgreSQL refuses a value past its btree entry (2,704 bytes) | Strapi API style only (StrapiValidator, `mb_strlen`); not the Laravel API style, not the admin form |
| Filament (Strapi storage) | Strapi's varchar(255) | Strapi's varchar(255) | Strapi's varchar(255): MySQL and PostgreSQL refuse past 255 | as before | StrapiValidator |
| Express | `text` (SQLite), varchar(255) | varchar(255) | varchar(255) whatever the bound on MySQL and PostgreSQL | varchar(255) | nowhere |
| Strapi | varchar(255) | varchar(255) | varchar(255) whatever the bound | varchar(255) | Strapi's validator (yup, UTF-16 code units) |

A `text` field was sized by Phase 100 everywhere camis makes the column; Strapi's text is always a
longtext.

- **The column (`stringColumn`, `adapter-kernel`).** A string, email or uid with no bound keeps the
  target's own string column (255). A bound up to `STRING_LENGTH` (255) is a string column of that
  length. Past it the column is the text tier holding the bound (`tierHolding`, Phase 100's tiers:
  TEXT up to 16,383 characters, MEDIUMTEXT up to 4,194,303, LONGTEXT above), because a VARCHAR's
  whole declared length counts toward MySQL's 65,535 bytes a row (TEXT counts a few bytes): a
  bounded string's column that is not unique is never wider than an unbounded one's, so a table
  holds as many. A unique string cannot be a TEXT, which an index does not take whole: it stays a
  string column, capped at `INDEXED_STRING_LENGTH`, 673 characters: a PostgreSQL btree entry holds
  2,704 bytes (a third of an 8 KiB page), 12 of them its headers, which leaves 673 four-byte
  characters (PostgreSQL 16 takes 673 distinct ones and refuses 674 with "index row size 2712
  exceeds btree version 4 maximum 2704"; MySQL InnoDB's index key holds 3,072 bytes). A unique
  bound from 256 to 673 is therefore a VARCHAR wider than an unbounded string's, up to 2,692 of the
  65,535 bytes a MySQL row may take. `stringsBeyondColumns` lists, located, each bound its column
  cannot hold: a unique bound past 673, and one past LONGTEXT; each adapter words its own
  `stringLength` downgrade gap. The write paths camis generates check a capped column's length
  rather than the bound (`enforcedLength`; on the Strapi API style `checkedLength`, which also caps a
  string at Strapi's varchar(255) on Strapi's storage layout), so a value between the cap and the
  bound is refused as invalid (400 or 422), not a database error, and the gap states that length.
  The rule follows the IR's `unique`, not whether the index survives: on the Strapi API style a
  component's unique field and a draft-and-publish or localized type's lose their index (their
  uniqueness is the validator's) and keep the capped string column, so the gap says the field is
  declared unique and sized to what a unique index holds.
- **Filament.** One migration serves every database: `$table->string(c, n)`, or `text`,
  `mediumText`, `longText` (Laravel makes all three a `text` on SQLite and PostgreSQL). On Strapi's
  storage layout the column is the one Strapi made: a bound past 255 is a `stringLength` gap there,
  since the column is a varchar(255) unless the Strapi project gave it column settings, which no
  migration of ours can know, so StrapiValidator checks such a string at 255 characters.
- **Express.** SQLite keeps `text`, which takes any length, indexed or not. MySQL follows
  `stringColumn` (`varchar`, `text`, `mediumtext`, `longtext`), with the gap. PostgreSQL makes a
  bound up to 255 a `varchar(n)`, a unique one a `varchar` capped at 673 with the gap, and a longer
  one otherwise a `text`, which takes any length. `MAX_LENGTHS` holds the capped length on MySQL and
  PostgreSQL.
- **Strapi.** Strapi 5.48's database layer makes a string, email or uid a varchar(255) whatever its
  bound (`@strapi/database` schema.js, `type: 'string'` with no length) and lays an attribute's
  `column` over it, as Phase 98 uses for decimals: a bound past 255 that is not unique gets
  `"column": { "type": "text", "args": ["longtext"] }` whatever its tier, because Strapi's MySQL
  schema inspector reads back only a longtext as a text column, so a text or mediumtext column would
  differ from its settings and be altered again on every start; a unique one gets
  `{ "type": "string", "args": [n] }` (knex's `string(name, n)`), with the same gap past 673 or
  LONGTEXT. Strapi's validator checks the IR's bound, which camis does not replace, so a unique
  value between 673 characters and its bound is a database error there, as the gap says. The
  importer ignores a string's column settings, which camis derives from the bound, so a generated
  schema round trips; the boot smoke boots such a schema.
- **Defaults on text columns.** MySQL takes no literal default on a TEXT column
  (ER_BLOB_CANT_HAVE_DEFAULT), so a default on a string bounded past 255, or on a `text` or
  `richText`, is not the database's: Filament's migration leaves it out and the model applies it
  (`$attributes`, on an entry's model and a component's child model, on every database, since one
  migration serves them all), and Express on MySQL applies it with Drizzle's `$defaultFn` (also for
  an enumeration, a text there). Each is a located `textDefault` downgrade gap: a row inserted
  without the model or Drizzle gets none. Strapi applies defaults itself, as do the Strapi API
  style's StrapiValidator and Strapi's storage layout.
- **Enforcement, in characters.** A `maxLength` counts Unicode code points, as PHP's `mb_strlen`
  does and as a VARCHAR's length does. `characterCountVectors` (`adapter-kernel`) are the canonical
  vectors: ASCII, two-, three- and four-byte characters, characters past the Basic Multilingual Plane
  and combining marks and modifiers. The Laravel API style validates `RULES` (`max:n` for each
  bounded field, own and embedded) on create and update, after authorizing: Laravel's `max` rule
  counts a string with `mb_strlen` (`Validator::getSize`) and answers 422. Each checks the length
  `enforcedLength` gives, a capped column's where it is less than the bound. The Filament admin form
  (TextInput, Textarea, MarkdownEditor) adds `->rule('max:n')`, not `->maxLength(n)`, whose HTML
  `maxlength` a browser counts in UTF-16 code units and would stop a bound's worth of emoji at half.
  The Strapi API style's StrapiValidator already counted `mb_strlen`; REST, GraphQL (dispatched to
  the REST controllers), single types and a new locale's version all go through it. Its MCP tools'
  input schemas state the same `checkedLength` as the `maxLength` of every bounded string, email
  and uid (Strapi states none for an email or a uid; camis does, so MCP and REST agree), and the MCP
  server checks a tool call's arguments against them, so `create_*`, `update_*` and a single type's
  write refuse a value past the length REST checks with "Input validation error: Invalid arguments
  for tool …"; the OpenAPI document states it too. Express generates
  `src/lengths.ts` (`characterCount`: `Array.from(value).length`, code points) and each router with a
  bounded field refuses a body whose value is longer, answering 400
  `{ error: "<field> must be at most <n> characters" }`: on a secured API it checks what the caller
  may write, after the record condition refuses a row the role could not have written (403) and the
  field rules strip what it may not write, so a stripped field past its bound is no 400. The
  length smoke exercises the 400 over HTTP on SQLite, MySQL and PostgreSQL (until Phase 103 the
  generated routers called better-sqlite3's synchronous API and served writes on SQLite only, and
  the smoke checked MySQL's and PostgreSQL's columns through the driver). Real Strapi counts with yup's
  `value.length`, UTF-16 code units, so it refuses a value of characters past the Basic Multilingual
  Plane at half the bound: stricter than the IR's bound, never looser, so no column overflows; it is
  Strapi's validator, which camis does not replace, and is not reported as a gap.

Not covered: a dynamic zone item in an MCP tool call, which Strapi's input schema leaves
unchecked (on PostgreSQL and on MySQL in strict mode an item past a capped column fails in the
database and the call answers an execution error, nothing written; SQLite ignores a VARCHAR's
length and stores the item as sent); a Strapi archive's import (data transfer), which writes rows as Strapi's
does, without validation; an unbounded string is still checked nowhere but StrapiValidator (which bounds a
string at 255) while its column is a varchar(255); `minLength` is still
enforced only by StrapiValidator; a unique index over more than one column (none is generated for a
string) would hold less than 673 characters; a JSON column's default, which MySQL also refuses as a
literal; existing databases keep their columns until a migration changes them
(the Content-Type Builder's schema sync changes a string to a text, within one group, as before).

Exit: `string-size.test.ts` and `character-count.test.ts` (kernel); `string-columns.test.ts` in each
adapter (goldens `string-sizes/create_entries_table.php` and `string-sizes/entry.schema.json`; the
Express gap on MySQL, and for a unique string on PostgreSQL); `mcp-tools.test.ts` (golden
`string-sizes/create_entry.input.json`) and `openapi.test.ts` for the checked length;
`max-length.test.ts` in Filament (goldens `string-sizes/EntryForm.php`
and `EntryApiController.php`, and `mb_strlen` counting the vectors where PHP is installed) and in
Express (goldens `lengths/lengths.ts.txt` and `lengths/entries.routes.ts.txt`, the generated
`lengths.ts` loaded and counting the vectors); in CI the `text-columns` job runs `StringSizesTest.php`
(the string-sizes fixture on the Strapi API style: values of four-byte characters at each bound, a
unique value of 673 distinct four-byte characters, the API and admin form refusing one more, the API
refusing 674 characters for a unique field bounded at 1,000 with 400, the MCP `create_entry` and
`update_entry` tools refusing them as invalid arguments, and a create without
`tagline` (bounded at 500, a TEXT) or `summary` storing their defaults, whose MySQL leg migrates the
defaulted text columns) and the `boot` job round trips a 1,000-character subtitle through the Laravel
API style and refuses 1,001, on SQLite, MySQL and PostgreSQL; the `adapter-express-boot` workflow
runs `length-smoke.ts` as a step of its own on all three, before the boot smoke: on SQLite over HTTP
on a secured project (values at each bound kept, one character more refused on create and update, a
create the record condition refuses a 403 even past a bound, a stripped field past its bound no 400,
a text column's default stored), and since Phase 103 the same over HTTP on MySQL and PostgreSQL,
in a database of its own so drizzle-kit's push meets no other project's tables. That workflow is disabled for inactivity on
GitHub and its last scheduled runs on master failed on every leg, so it does not run on pull
requests until it is enabled. SQLite and PostgreSQL ran locally for the Filament tests and the
Express length smoke; MySQL runs only in CI.


## Phase 103 — the Express API on every database (`adapter-express`)

Issue #128, item 1. The generated routers and `src/morphs.ts` called drizzle's better-sqlite3 API
synchronously (`.all()`, `.get()`, `.run()`, `.returning().get()`), which the postgres-js and mysql2
clients do not have: on MySQL and PostgreSQL every route answered 500
(`db.select(...).from(...).all is not a function`), and the boot smoke's server never came up. The
project builds its `db` from the dialect it is generated for (`src/db/client.ts`: better-sqlite3,
postgres-js or a mysql2 pool), and the connection comes from the environment.

- **Awaited queries.** Every drizzle query builder is a promise on all three clients (on
  better-sqlite3 it runs when awaited), so the routers await each query and are the same text on
  every database but for two calls: an insert takes its id from `RETURNING` (`.returning({ id })`)
  on SQLite and PostgreSQL and from MySQL's insert id (`$returningId()`) there, and a secured
  router's `lockRow` adds `.for("update")` on PostgreSQL and MySQL. No MySQL write returns its row,
  so on every database a create and an update read the row back by id (`find`: `limit(1)`, its first
  element), keeping the answers the same; a create whose row is not there to read back throws, so it
  answers 500 (the write succeeded; a 404 would misdescribe it), while an update's answers 404. A
  list is ordered by id, which no database guarantees without an `ORDER BY`. The secured list still
  filters, sorts and counts in JavaScript, so its `Content-Range` total is a length, never a
  database's bigint count, and it reads each row's links concurrently through the pool, unbounded.
- **Ids.** Each router's `param("id", routeId)` (`src/ids.ts`) serves only an id written as one
  (`/^[1-9]\d*$/`, so no `0001`) from 1 to 2,147,483,647, what an integer id column holds on PostgreSQL and MySQL; any other id answers the
  JSON 404 before a query, on every database. PostgreSQL refuses to compare an integer column with
  NaN or with a number past its range, which answered 500 before. A link naming such an id is
  refused (400) as naming no entry.
- **Errors.** The project uses Express 4, which does not catch a rejected promise: each route is
  wrapped in `asyncRoute` (`src/async-route.ts`), which hands the error on, and no rejection is left
  unhandled. The last middleware, `errorHandler` (`src/error-handler.ts`), answers a 500 with
  `{"error":"internal error"}` and nothing of the error (no stack, query or path), logging to the
  server's stderr only the error's name, its message and its stack frames, or for an error with a
  code (a driver's, whose `sql`, `parameters` or `detail` carry the values and whose message can
  quote one) its name, its code and its frames; a client error a middleware hands on (`express.json()`'s 400 for a body that does
  not parse) answers `{ "error": <its message> }`. Express's own handler answered an HTML page with
  the stack, which can hold a failed query's text. The routes' own 4xx answers are unchanged.
- **Transactions.** `atomic` (`src/db/atomic.ts`, generated for a secured project or one with
  to-many links) is drizzle's `db.transaction` on a connection of its own on PostgreSQL (READ
  COMMITTED) and MySQL (READ COMMITTED, asked for: at InnoDB's default REPEATABLE READ, gap locks
  deadlocked concurrent link writes, which delete an owner's link rows and insert them again). Every
  query the work makes goes through its `tx` (`lockRow`, `permittedUpdate`, `checkLinks` and the
  link reads and writes of `src/morphs.ts` take an executor), never the pool: a transaction holds a
  pooled connection, and a query through the pool inside it waits for a second one, so as many
  concurrent transactions as the pool holds (10) waited forever. When the database rolls a
  transaction back to break a deadlock or a serialization conflict (MySQL 1213, PostgreSQL 40001
  and 40P01), `atomic` runs the work again after a pause of 10 to 50ms, three attempts in all; the
  work only queries through its `tx` and returns what it found (the answer is sent after `atomic`
  returns), so running it again is safe. MySQL's lock wait timeout (1205) is not retried: the work
  already waited `innodb_lock_wait_timeout` (50s by default) for its lock and would wait as long
  again, so it answers 500. A MySQL server logging with `binlog_format=STATEMENT` refuses a write at
  READ COMMITTED (error 1665); the generated project needs ROW or MIXED, MySQL 8's default being
  ROW. On SQLite, whose drizzle transaction
  takes no async work, it is `BEGIN IMMEDIATE` … `COMMIT` by hand, one at a time: a second call
  waits for the first (a promise chain), a call inside a transaction's work is refused with an
  error naming it, and a rollback that fails is logged without hiding the work's error. The work
  awaits only better-sqlite3 queries, which settle before any other request's callback runs, so no
  other statement falls inside; and BEGIN IMMEDIATE holds the whole database for writing. What is
  atomic, per write:
  - *A secured update* reads its row (`lockRow`: `SELECT … FOR UPDATE` on PostgreSQL and MySQL,
    which waits for any other write holding the row and then reads its committed version), checks
    the record condition, the field rules, the links' targets and the bounds on that row
    (`permittedUpdate`), writes it and its to-many links, and commits, in one transaction: a write
    that takes the row out of the caller's condition first makes the update a 404, never a write.
    With an AI field, the fields are generated first (the provider is awaited outside any
    transaction) from the row as read then; inside the transaction the row is read locked and
    checked again, and if what the caller may write has changed the update answers 409 and writes
    nothing.
  - *A secured delete* reads its row locked, checks the record condition, deletes its to-many links
    and the row, and commits, in one transaction.
  - *A create* (secured or not) is one statement, or the row and its to-many links in one
    transaction; its record condition is on the body, which no other write changes.
  - *An unsecured update or delete* has no condition to keep. Without to-many links it is one
    statement: a concurrent delete leaves an update no row to write, and its read back answers
    404, not 500. That holds of the race only: a value the database refuses on a foreign key
    still answers 500 (unchanged by this phase), so an update setting a manyToOne column to an id
    no row has, or a delete of a row another type's rows reference, answers 500. With to-many links an update
    first looks the row up through the pool and answers a missing one with 404 before it checks
    the links or generates AI fields; that look-up only answers early, and decides nothing. It
    then reads the row locked inside the transaction that writes the row and its links
    (`lockRow`, as a secured one does): concurrent updates of one row take
    turns, each replacing the links the one before it left, so the row ends with exactly one
    update's links; an update after a delete finds no row and answers 404, and a delete after
    nothing answers 204 as before. (Before, the row was looked up through the pool before the
    transaction: at PostgreSQL's READ COMMITTED a second update's delete of the link rows skipped
    the first one's new rows, so both sets survived, and an update inserting link rows after a
    delete's made the delete fail on the foreign key, a 500.)
  - Outside every transaction: the read back after a write (another write may land between the
    commit and it, and show in the answer); a create's link targets, and an unsecured update's,
    checked through the pool (`checkLinks(db, …)`) before its transaction, so a target deleted
    between the check and the write is linked to nothing and is left out when the links are read;
    a create's and an unsecured update's AI fields, generated before the transaction. A secured
    update reads its link targets inside its transaction but unlocked, so on PostgreSQL and MySQL
    an entry hidden or deleted by a concurrent write after its check may still be linked (on SQLite
    the transaction holds the database, so it cannot).
- **An unsecured update with nothing to write** answers the row unchanged, as the secured router
  does, where it sent an empty `set({})` and answered 500.
- **The smokes.** `boot-smoke.ts` (the secured project, now also its list, update, an update with
  nothing to write, delete, ids 2,147,483,648, 99,999,999,999, `0001`, forty zeros and a one, and
  one that is not a number as
  the JSON 404, and a body that does not parse as a JSON 400; the AI project, which also checks an
  update with nothing to write and an update of no row; and `morph-smoke.ts`, which also refuses a
  link to an id past the range, and sends 16 concurrent creates with to-many links and then 24
  concurrent link-writing updates, 8 of them of one note, more than the pool holds: every one
  answers within 30s, none with a 500, and a read afterwards answers; and on the same fixture
  without roles, five rounds of 8 concurrent updates of one note, which must leave exactly one
  update's links, then 5 updates racing its delete, which answer 200 or 404 and the delete 204,
  never 500) and `length-smoke.ts` drive the API over HTTP, writes included, on
  SQLite, MySQL and PostgreSQL. On MySQL and PostgreSQL the length smoke races a secured update
  against a second connection that holds the row locked for 1.5s and then closes it: the update
  waits for the lock and answers 404, and the row keeps its value. Each project has a database of
  its own next to DATABASE_URL's (`scripts/smoke-project.ts`), dropped when the smoke ends, on
  failure too (a failing drop is logged and fails the run without replacing the smoke's own
  error; the server's process group gets SIGTERM, then SIGKILL after 5s); the boot smoke builds the dialect-agnostic admin on SQLite only. Every smoke starts
  its server in a process group of its own and stops the group, so no `tsx` server outlives it (the
  boot smoke left its servers running before).

Not covered: a date sent as a string, which drizzle's timestamp columns do not take on any database
(unchanged); a foreign key or other column value a database refuses (out of range, of the wrong
type), which answers the JSON 500, not a 400; a link's target changed concurrently on PostgreSQL
and MySQL (above).

Exit: `async-queries.test.ts` (no synchronous call on any dialect or router variant, every route
wrapped, the `:id` guard on every router, the routers differing across dialects only in the
insert's id and the row lock, a secured update and delete reading, checking and writing in one
transaction, the AI fields generated outside it and checked again inside, a create that cannot read
its row back throwing, the error handler mounted last, goldens `async-route.ts.txt`,
`error-handler.ts.txt`, `ids.ts.txt`, `atomic/atomic.<dialect>.ts.txt` and
`morphs/notes.routes.mysql.ts.txt`, idempotent regeneration on every dialect);
`generated-runtime.test.ts` (the generated SQLite `atomic` run on better-sqlite3, the major
generated projects install (12): a second transaction waits, a nested one is refused and the outer
rolled back, a failed rollback keeps the work's error; the PostgreSQL and MySQL `atomic` against a
stand-in client: retried on a deadlock up to three attempts, not on another failure, MySQL at READ
COMMITTED; the id guard; the error handler leaking nothing of a 500 and logging no value a forged
mysql2 or postgres-js error carries, a retried transaction pausing first, for 10ms plus up to
40ms at random); a test that each router
variant (the secured ones with an AI field, with and without links, the unsecured one with an AI
field and links, and the unsecured one reading inverses, included) has the number of
`atomic` callbacks it should, none of which names `db`, calls `find` or `view`, calls a link
check without an executor, or awaits anything but a query through its `tx` or a helper handed
the `tx` (so never the AI provider); an unsecured update and delete of a row with to-many links
reading it locked inside the transaction, the update answering a missing row with 404 before
checking its links; the generated `package.json` stating Node 20 or later, for which
better-sqlite3 12 has prebuilt binaries; the router goldens
regenerated; `syntax.test.ts` parses the morphs project on every dialect; the
`adapter-express-boot` workflow's `smoke:lengths` and `smoke` steps on SQLite, MySQL and
PostgreSQL. Both smokes ran locally on SQLite, PostgreSQL 16 and MariaDB 10.11; MySQL 8 runs in CI.

---

## Phase 102 — an endpoint's declared guards: throttle, body size, media types and cross-origin answers (`ir-schema`, `adapter-kernel`, `adapter-filament`, `adapter-strapi`, `adapter-express`, `cli`)

Issue #98. A public ingestion endpoint is called cross-origin by a browser SDK, with `fetch`
(`application/json` and a custom write-key header, so a preflight, credentials omitted) or with
`navigator.sendBeacon` (a `text/plain` body). Which origins it allows is data (a row the key finds),
so the handler decides the origin; before this phase the handler was also the only defence against
floods, large bodies and other content types, and the project's global CORS answered its preflight
with the app's settings, which do not allow a custom header.

- **IR.** An `endpoint` takes four optional settings: `throttle: { perMinute }` (a whole number from
  1 to 2147483647, so no target writes it in exponent form; requests a minute per caller address,
  refused requests included, then 429 with `Retry-After`), `maxBodyBytes` (1 to 2147483647; a
  larger body, declared or sent, is 413), `accepts` (media types, `type/subtype` without parameters
  or a wildcard such as `text/*`, `invalid_media_type` otherwise;
  another `Content-Type` is 415, a request's parameters such as `;charset=UTF-8` ignored, and a
  body sent with no `Content-Type` refused) and `crossOrigin: { headers }` (header names as HTTP
  tokens, `invalid_header_name` otherwise): the endpoint answers browsers on any origin without
  credentials, its preflight allowing its method and exactly those request headers, and every
  answer, refusals included, carries `Access-Control-Allow-Origin: *` and exposes `Retry-After`;
  `Access-Control-Allow-Credentials` is never sent. `crossOrigin` without `public: true` is
  `cross_origin_not_public`, since a page on any origin must reach nothing a credential guards. The
  route checks them in this order: preflight, throttle, media type, body size, then the handler. An
  endpoint's error is now located by its name (`location.rule`). The IR reserves no path parameter
  name: how a target tells its endpoints apart is the target's own.
- **Kernel.** `endpointThrottleEnv` names each endpoint's override in one scheme for every target,
  `CAMIS_ENDPOINT_<NAME>_THROTTLE_PER_MINUTE` with the name in upper snake case (`IngestEvents` is
  `CAMIS_ENDPOINT_INGEST_EVENTS_THROTTLE_PER_MINUTE`), read alike by both targets: a whole number in
  ASCII digits overrides the IR's rate, floored at 1; anything else (unset, empty, `1e3`, a sign,
  words) keeps the IR's rate. Past any real rate the two part: Strapi keeps the IR's rate for a
  number beyond 9007199254740991, while PHP's `(int)` saturates at `PHP_INT_MAX` (no limit in
  practice, which is what such a number asks for) up to the largest double (about
  1.7976931348623157e308; a number past it reads as INF) and reads a larger one as 0, floored to 1
  (stricter, never open): the boundary is that value, not a count of digits (309 digits from
  `17976931348623157` followed by zeros still saturate). Only Strapi has a tracked-caller cap; Laravel's cache holds
  Filament's counts. `isGuardedEndpoint` and
  `endpointGuardNames` tell the adapters which guards an endpoint has.
- **Filament (Strapi API style, laravel storage).** A guarded endpoint's route names the runtime
  `StrapiEndpointCors` (outermost) and `StrapiEndpointGuard`, which read
  `config/camis-endpoints.php` (generated only with a guarded endpoint) by the route's endpoint
  name, per request, so `config:cache` keeps working. Every endpoint route names its endpoint in the
  route default `camis.endpoint` (it was `endpoint`), which `CamisEndpoints` and both middlewares
  read: Laravel lets a path parameter replace a default of the same name, and an IR path parameter
  is letters, digits, `_` and `-`, so the dot keeps a parameter (`/memos/:endpoint/tally`) from
  choosing another endpoint's handler, roles or guards; `route:cache` keeps it; a route naming an endpoint the config lacks
  (a config cache older than the routes) answers 500 rather than check nothing. The guard counts
  through Laravel's `RateLimiter` in a bucket per endpoint, an IPv6 caller by its /64 and an
  IPv4-mapped one as its IPv4 address, keyed by a 32-character prefix of an HMAC-SHA256 of that
  address under `APP_KEY` (the cache holds no address, and no list of addresses reverses it without
  the key; an empty `APP_KEY` answers 500 rather than key it with nothing), the count `hit()`
  returns deciding; it reads at most one
  byte past the limit from the body's stream, besides the declared `Content-Length`; its refusals
  are thrown, so `StrapiErrors` answers `RateLimitError`, `UnsupportedMediaTypeError` and
  `PayloadTooLargeError` in Strapi's error body. Cross-origin endpoints route one `OPTIONS` per path
  (Laravel keeps only the last route of a method and path), whose `camis.endpoint` default lists every
  such endpoint on it; `StrapiEndpointCors` answers it for the one whose method the preflight asks,
  with `Vary: Access-Control-Request-Method, Access-Control-Request-Headers` (never `Origin`, since
  every answer allows `*`); it sets the CORS headers on whatever the route
  answers, the guard's refusals and the handler's errors included. Laravel's `HandleCors` is global
  and runs before routing, so `camis scaffold` adds to `bootstrap/app.php`, beside the
  `StrapiErrors` block, `HandleCors::skipWhen(StrapiEndpointCors::answers(...))`, guarded by the
  class existing: `answers()` matches the request against the routes and skips the app's CORS only
  for a route that runs `StrapiEndpointCors` (a preflight only when it asks for the method of an
  endpoint on the path), so every other route, and another method's preflight on the same path, keep
  `config/cors.php` unchanged. `camis build` warns, with the lines to add, while an app scaffolded
  before lacks them. The contract's docblock says what the route checked, and a public endpoint's
  that its handler is the only authorization; DEPLOY.md lists each guarded endpoint's guards and
  variable (a `|` or backtick in a header name escaped in its table), how the throttle reads the
  caller's address behind a proxy, and where the guards stand beside authentication. Elsewhere the endpoint gap names the guards that are not generated either.
- **Strapi.** Two generated global middlewares (an underscore no IR middleware's file name has),
  each only when an endpoint needs it, both matching an endpoint's path under `api.rest.prefix` as
  `@koa/router` does (any case, an optional trailing slash, a `:param` as one segment; a GET's HEAD
  too). `src/middlewares/camis_endpoint_cors.ts`, listed after `strapi::errors` and
  `strapi::security` and ahead of `strapi::cors`, answers a preflight asking for the method of a
  cross-origin endpoint on the path itself (with the `Vary` above), so `strapi::cors` never sees
  it, and on that endpoint's actual request sets its CORS headers and replaces those `strapi::cors`
  set on the way out, a refusal and an error thrown below included.
  `src/middlewares/camis_endpoint_guards.ts`, listed after `strapi::cors` (so a refusal on an
  endpoint without `crossOrigin` carries the app's CORS headers, and an allowed origin can read the
  429 and its `Retry-After`) and ahead of `strapi::body`, checks the guards and refuses in Strapi's
  error body without calling the rest. A refusal that leaves a body unread sends
  `Connection: close` and closes as nginx lingers: from the refusal on it reads and discards the
  body still coming, counting it in a `data` listener (read there, since Node would otherwise
  discard it uncounted once the answer is sent), and once past 1 MiB (by at most the piece that
  takes it past, so about 1 MiB) stops reading rather than drop the connection, since on a fast
  link 1 MiB comes within a millisecond and a reset then can still beat the answer to a client busy
  sending; once the answer is sent it takes back Node's own close
  (which, with request bytes unread, would make the kernel reset the connection and could drop the
  answer), shuts only its sending side, and drops the connection when the client ends or 2 seconds
  have passed, so a client can neither hold it open by streaming the rest nor lose the answer to a
  reset. A request pipelined behind the refused one must not be processed (RFC 9112 §9.6): the
  refusal marks the connection in a `WeakSet` the two middlewares share under a `Symbol.for`
  registry key (each is a module of its own), as soon as the refusal is decided (for a chunked body,
  when the limit is passed, since Node may read the next request before the refusal is written),
  and the mark is checked first thing in the first camis middleware on the chain (either one): a
  request on a marked connection is dropped with Koa's `ctx.respond = false`, unanswered, with no
  `next()` and nothing destroyed, which would reset the connection under the refusal; the lingering
  close then ends it. Only `strapi::logger`, `strapi::errors` and `strapi::security` run before
  that check (and `strapi::cors`, in a project with no cross-origin endpoint): they log, catch and
  set headers, process nothing, and an answer `strapi::cors` writes to a preflight is never sent,
  the sending side being shut. The size is checked from `Content-Length` (Node reads
  no more than a declared length), and a body sent without one (chunked) is read up to one byte
  past the limit before `strapi::body`, refused, or handed on as the same request with that body
  and its length. The throttle counts in the process's memory, as users-permissions'
  `koa2-ratelimit` does by default, per endpoint and caller (an IPv6 caller by its /64), keyed by
  an HMAC-SHA256 of the address under the app's keys (`server.app.keys`, `APP_KEYS`; the
  middleware refuses to start without them). Each endpoint has its own counters. A count lives in
  the fixed minute window it began in, by the monotonic clock (`performance.now()`, so a step of
  the wall clock changes nothing), and at a window's turn the one before it is dropped whole, so no
  request walks the callers. Each endpoint tracks at most `CAMIS_ENDPOINT_MAX_TRACKED_CALLERS`
  callers (read as a rate override is, 100000 by default; a number in digits too large to count
  exactly, past 9007199254740991, keeps the default, as it keeps the IR's rate for a throttle's
  variable, rather than read as Infinity and lift the cap or the limit; the middleware's config is
  not used, since camis regenerates `config/middlewares.ts`), about 205 bytes each, about 20 MB per
  throttled endpoint at the default (measured on Node 22). A count stops taking room once it has
  expired: each window's map holds its counts in the order they began, which is the order they
  expire (a count in the current window's map never expires before the turn, so none is replaced
  there), so when the cap is full the oldest count, the first key of the previous window's map, is
  dropped if it has expired and the caller takes its room, in O(1). The cap therefore binds only on
  callers active within the last window. While it does, every caller not tracked shares one
  overflow count for the endpoint, limited to the endpoint's `perMinute` a window. So memory stays
  bounded, the callers not tracked together make no more than the endpoint's rate, one endpoint's
  flood of addresses leaves every other endpoint's counts as they were, and a caller already
  tracked keeps its own count until it expires. What remains: an attacker keeping the cap's worth
  of distinct callers (IPv6 counted per /64) active every minute keeps the cap full, and every
  caller not already tracked then shares the endpoint's `perMinute` in total; DEPLOY.md says so,
  with the mitigation (a limit at the reverse proxy or network, or a larger
  `CAMIS_ENDPOINT_MAX_TRACKED_CALLERS` at about 205 bytes a caller). A project with a guarded endpoint also gets a
  generated `DEPLOY.md` saying all this to its operator, with the guards' table (shared with
  Filament's DEPLOY.md through the kernel's `endpointGuardsTable`, which takes the route prefix
  from each adapter: `/api`, where Laravel serves `routes/api.php` and where Strapi serves the
  content API, `config/api.ts` as camis writes it setting no `rest.prefix`). No
  dependency is added: the middlewares import only Node's modules and `@strapi/strapi`'s types. `strapi::body` parses a JSON
  body up to 1mb and a text or form body up to 56kb (koa-body 6's defaults, which camis's
  `config/middlewares.ts` keeps), so a `maxBodyBytes` above that for an accepted type, or for any
  type when `accepts` lists none, is a located `endpointBodyLimit` downgrade gap. A public
  endpoint's seeded controller says its handler is the only authorization. `camis import strapi`
  reads the endpoint's route back without its guards, which it does not import (a project's own
  middlewares stay `customMiddleware` gaps); the generated middleware carries the generated marker
  and is passed over, so a generated project still imports with no gap.
- **Express** reports each endpoint as before; a guarded one's gap names its guards.

The caller's address is only as good as the deployment's proxy setting. Laravel reads it from the
request; behind a proxy it does not trust (`trustProxies`, as DEPLOY.md's Sign-in sessions says)
every caller shares the proxy's address and one count, and trusting `'*'` where clients reach the
app directly lets each name its own address. Strapi with `server.proxy` on takes the address from
`X-Forwarded-For`, which a client writes unless the proxy in front replaces it, so there the
throttle is only as good as that proxy's configuration.

On both targets the windows are fixed minutes, so a caller can make up to twice its rate across a
window's turn; grouping IPv6 by /64 puts callers who share one in a single count (those behind one
NAT64, Teredo clients of one relay, every host of a shared /64); and since the key is an HMAC under
the app's key (`APP_KEY`, `APP_KEYS`), changing that key starts every count afresh. All three are
in each target's DEPLOY.md.

The guards beside authentication: on Filament, a public endpoint's route runs the guards and then
the handler; a non-public one's route group checks the caller's credentials first, then the
guards, then `CamisEndpoints` the roles the IR lists, then the handler. On Strapi both middlewares
are global, so they run before the router authenticates the caller and asks its role, on every
endpoint.

Recorded exception to "unguarded output unchanged": every public endpoint's generated contract
(Filament, `app/Hooks/Contracts`) now says its handler is its only authorization, guarded or not,
so regenerating an existing project changes that generated file; the Strapi target's seeded
controller says it too, but a seeded file is written only once, so only a newly seeded endpoint
carries it. No hand-written handler is touched. Likewise every endpoint's route in
`routes/api.php`, guarded or not, now names its endpoint in `->defaults('camis.endpoint', ...)`
instead of `->defaults('endpoint', ...)`, and `CamisEndpoints` reads that name, so regenerating
changes both generated files in an existing project (the routes golden changes for every endpoint).

Not covered: Laravel decodes a JSON body when it captures the request (`Request::createFromBase`),
before any middleware, so for JSON the 413 keeps the body from the handler but not from that
decoding, which PHP's `post_max_size` bounds; a multipart body PHP has already parsed is checked by
its declared length only. The Strapi target's throttle counts per process (several Strapi processes count apart),
and `strapi::cors` still runs on a cross-origin endpoint's actual request before its
headers are replaced (it adds `Vary: Origin`). A body's size counts the bytes as sent, before any
`Content-Encoding` is undone. Which origins an endpoint serves stays the handler's to decide. An app
scaffolded before this phase answers a cross-origin endpoint's preflight with its own CORS until
`bootstrap/app.php` has the lines `camis build` prints. On Filament, the 500 a guarded route answers
when its config entry is missing carries no CORS headers, so a browser on another origin cannot read
it; a plain `OPTIONS` (no `Access-Control-Request-Method`, so no preflight) on a path shared by
cross-origin endpoints is answered with all their methods and no request headers. On Strapi, while
an endpoint's tracked-caller cap is full of callers active within the last window, a new caller
there, or a returning one whose count has expired, shares the one overflow count with every other
caller not tracked, so it can be refused for requests others made until the oldest count expires.
A client that reads nothing until it has sent the whole body loses a Strapi refusal to the reset 2
seconds on when more than about 1 MiB of its body is still to come once it is refused (counted from
the refusal, not the limit: for a 429, a 415 or a 413 by `Content-Length` that is the whole body),
as it would behind nginx once the lingering time is up; and a request pipelined
behind a refused one is dropped only if Node reads it after the refusal is decided, which the
middlewares Strapi runs ahead of them (all synchronous up to `next()`) ensure for a body read in
one go, but which a project's own asynchronous middleware listed ahead of them would not.

Exit: `custom-code.test.ts` and `parse.test.ts` (ir-schema: the four settings, `crossOrigin` without
`public`, bad header names and media types, wildcards, rates and sizes below 1 or above
2147483647, any path parameter name taken, `endpoint` included, the error located by the endpoint's
name); `endpoint-guards.test.ts` in the kernel (the variable's name, the guards named, the guards'
table under the route prefix each target passes, `/api` on both);
in Filament, `endpoint-guards.test.ts` (the author-role fixture gains MemoIngest with all four, and
MemoRestate, a cross-origin PUT on its path, and MemoTally, `GET /memos/:endpoint/tally` with a
throttle; the routes and the one preflight route naming both, every route's `camis.endpoint`
default and the files reading it, goldens `camis-endpoints.php` and `MemoIngestEndpoint.php`, the
runtime middlewares copied as they are, nothing emitted and the routes unchanged for endpoints with
no guard, DEPLOY.md, the Laravel API style's gap, and the config evaluated under PHP: the IR's rate,
the variable's in digits, 1 for 0, and the IR's rate for an empty, signed, exponent or worded
one; DEPLOY.md's proxy, authentication order and table escaping), `endpoints.test.ts` (golden `CamisEndpoints.php` gains
MemoIngest's and MemoRestate's rows; MemoPin's contract golden is unchanged); `scaffold.test.ts` in cli (the
`bootstrap/app.php` patch, idempotent, and the build warning); in Strapi, `endpoint-guards.test.ts`
(goldens `middlewares.guarded.ts.txt`, `camis_endpoint_cors.ts.txt` and
`camis_endpoint_guards.ts.txt`, each middleware only when needed, a project without guards
unchanged, the body limit gap, the seeded controller, the routes read back without guards, and the
generated middlewares loaded and run around a stand-in for `strapi::cors` against Koa-shaped
requests: the preflight with `Vary`, a PUT and a POST on one path each answered by the method
asked, another method's preflight and other paths left alone, the router's path spellings, JSON
and text bodies passed on with the CORS headers replaced, the headers kept on a thrown error, 429
with `Retry-After` counting refused requests per address and per endpoint, the app's CORS headers
on a refusal of an endpoint without `crossOrigin`, an IPv6 caller by its /64 and an IPv4-mapped one
as its IPv4 address, the HMAC under the app's keys, the variable read only in digits and its floor,
windows by a monotonic clock however the wall clock steps, each endpoint's own cap on callers
tracked from `CAMIS_ENDPOINT_MAX_TRACKED_CALLERS` (read only in digits), while full the callers
not tracked sharing one count at the endpoint's rate however many addresses they come from,
tracked callers keeping their own counts, another endpoint untouched, an expired count's room
freed for the next caller, the oldest first, new callers served once a flood's counts expire
though the flood returns every two minutes (at least 530 of 600, against 30 when expired counts
kept their room until the turn), only the oldest count looked at, no more callers kept than the
cap, no `Map` walked once more than
10000 callers have expired, 415 with and without a type, 413 by length, a chunked body counted,
refused or passed on whole, `Connection: close` after a refusal that leaves a body unread, a
request on a refused connection dropped unanswered by either middleware with nothing destroyed,
reading stopped on the piece that takes the drained body past 1 MiB and the connection dropped 2
seconds after the answer, and DEPLOY.md; then, behind a real `node:http` server running both
middlewares, a client refused mid-body seeing the server's side shut and the connection dropped
after the 2-second linger rather than reset, a GET, a preflight and an allowed POST pipelined
behind a refused declared or chunked body never reaching the handler while the client reads the
one 413 and a clean close, and a client in a child process (`scripts/streaming-client.mjs`)
streaming a 50 MB body, declared and chunked, reading the 413 in each of 10 runs, which the code
before the lingering close fails); `custom-code.test.ts`
in Express. In CI the author-role job patches `bootstrap/app.php` as `camis scaffold` does and runs
`EndpointGuardsTest.php` (the preflight's headers, JSON and `text/plain;charset=UTF-8` bodies
reaching the handler, 429 with `Retry-After` and the handler not run, refused requests counted, 415,
413 by `Content-Length` and by the body with a lying or absent `Content-Length`, the CORS headers on
every refusal and success and never credentials, while the app's CORS, set to allow credentials to
the browser's origin, still answers another route, its preflight, and another method's preflight on
the endpoint's path; MemoRestate's PUT preflight answered on the same route with its own headers
and `Vary`; MemoTally reached with its own handler and throttle whatever endpoint's name the path
holds; IPv6 callers counted by /64 under an HMAC keyed by `APP_KEY`; and 500 for every request
on a guarded route whose config entry is missing, or when `APP_KEY` is empty); `runtime-phpstan.sh` copies the two middlewares into the first app, whose
fixture has no guarded endpoint. Locally, `EndpointGuardsTest`, `EndpointsTest`, `AuthorRoleTest`
and `PublicActionsTest` ran on SQLite in a copy of a scaffolded strapi-php app, and the Strapi
middleware ran in front of Strapi 5.48's own `strapi::errors`, `strapi::cors` and `strapi::body`
and `@koa/router` (preflights for a POST and a PUT on one path, JSON, text, chunked bodies under
and over the limit, the throttle, a 429 on an endpoint without `crossOrigin` carrying the app's
CORS headers for an allowed origin, a client still streaming a chunked body after its refusal hung
up on within milliseconds over a keep-alive agent, and another route's CORS unchanged); no real Strapi project was booted, and Larastan did not run
locally.

---

## Phase 104 — a user deletes their own account (`permissions`, `adapter-filament`, `adapter-strapi`)

Issue #135. A signed-in user of the users-permissions API had no way to delete their own account;
the only user delete was an administrator's (`DELETE /api/users/:id`), and on the strapi-php target
it failed on the foreign key of every row the user owned, while on Strapi it left those rows
without an owner.

- **What a user owns.** A row is the user's when a field some grant `assign`s from `user.id` (in
  any role) holds the user: `assign` is the IR's one statement that a relation names the account
  that made the row, and the validator already requires it to be a `manyToOne`/`oneToOne` to the
  built-in user (`assign_not_user_relation`). No IR field is added: a second marker could disagree
  with the grants that fill the relation. `ownedRelations(doc, roles)` in `@camis/permissions`
  gives each owned content type its assigned fields (sorted, types in IR order), and both targets
  read it; a row is owned when any of its type's assigned fields holds the user. A relation to the
  user that no grant assigns (a reviewer, say) does not make a row the user's: it keeps the delete
  behaviour its target already gives it.
- **The route.** `DELETE /api/users/me` on both targets, beside `GET /api/users/me`; it takes no id,
  so it acts only on the session's own account. Without a session it answers as `GET /users/me`
  does on both targets, 403 `ForbiddenError` (Strapi's answer when the public role lacks a route's
  action, where the issue asked for 401: the targets answer every session route so), for a blocked
  or unconfirmed account the 401 `Invalid credentials` every session route answers, 401 for a
  full-access API token (no account), 403 for a token without the action. Success answers 200 with
  the user as `DELETE /api/users/:id` answers it (users-permissions' sanitised user, read before
  the delete), as Strapi's users-permissions `destroy` does; on strapi-php a refresh cookie sent
  with it is cleared.
- **The password.** The body is `{ "password": "..." }`, the account's current password, required
  by default so a copied access token alone cannot delete an account. A missing, non-string or
  wrong password answers 400 `ValidationError` "The provided current password is invalid", the
  answer change-password gives a wrong current password, after one hash check whatever was sent
  (strapi-php's `StrapiUsers::passwordMatches`, against its stand-in hash for an account with no
  password). `CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD` turns it off on both targets: `false` or
  `0` (any case) turns it off; anything else, unset or empty included, leaves it on. An account
  with no password (signed in through a provider) cannot delete itself while it is on; it can set a
  password through the recovery mail first.
- **What it removes, in order:** every owned row of every owned type, then the user's sessions and
  tokens, then the user, all in one transaction; a failure rolls everything back and answers the
  error. Rows are deleted one by one through the target's own delete (strapi-php: each model's
  `delete()`, which removes its components, media links and pivots and fires its webhooks and
  lifecycle hooks as the content API's delete does; Strapi: the document service's `delete` with
  `locale: '*'`, every version and locale of each owned document), types ordered so a type holding
  a key to another owned type goes first (the reverse of strapi-php's migration order). A row the
  user does not own is never deleted; one that links to a deleted row keeps the behaviour that link
  already has (set to null where the target keeps several rows per entry, refused otherwise), and a
  row naming the user through a relation no grant assigns keeps the key it has to the user (refused
  on strapi-php, as it refuses an administrator's delete): a refusing key fails the whole deletion
  and leaves everything as it was, answered as the content API answers such a refusal (on strapi-php
  400 `ValidationError` "Validation failed"). Giving a
  relation its own delete behaviour is issue #100's.
- **strapi-php.** `App\Support\StrapiAccounts` (static PHP) deletes in one `DB::transaction` on
  sqlite, mysql and pgsql alike: the owned rows of `App\Support\StrapiOwnedRows::TYPES` (generated,
  model class → assigned columns, in delete order), the `strapi_sessions` rows, the Sanctum tokens,
  then the user (Spatie detaches its roles on delete). `UserController::destroyMe` checks the
  password (`camis.users_permissions.account_deletion.require_password`), reads the user's wire
  shape, and calls it. The route takes its body as JSON only (`StrapiJsonBody`: 415 otherwise, an
  empty body passing) and its turn of a bucket of its own, `account-deletion`, counted per account
  like `password-change` at the credential rate (`CAMIS_AUTH_THROTTLE_PER_MINUTE`), after the
  session's credentials and the blocked check.
- **The administrator's delete.** `DELETE /api/users/:id` on strapi-php now goes through the same
  `StrapiAccounts::delete`, so a user who owns rows can be deleted, with those rows, in one
  transaction, where the foreign key refused it (400 `ValidationError` "Validation failed"): the
  rows were the user's and could not
  outlive them under a required owner key. No content relation's delete behaviour changes. The
  Content Manager's MCP `delete` tool, which deletes any type's rows generically, is unchanged and
  still refused by the key for a user who owns rows (a follow-up).
- **Strapi.** Served once the IR declares roles (no role could be granted it otherwise). The
  users-permissions `strapi-server` extension (emitted when the project has roles or inverse
  relations) sets `user.destroyMe` and puts its route first in the plugin's content API routes,
  ahead of `DELETE /users/:id`, which would read `me` as an id, behind users-permissions' own
  `rateLimit` (the throttle its change-password route has: koa2-ratelimit, 5 per 5 minutes by
  default, keyed per client address and path in the process's memory, as the Strapi target's other
  throttles count). Its key also holds the body's `email`, since Strapi 5.48's `rateLimit` keys
  every route outside its own short list by it: koa-body leaves a DELETE body unread, so the key
  cannot be varied today, but a project that configures body parsing for DELETE would let a caller
  vary `email` for a fresh bucket on every request. Since the body is unread, the controller reads
  it itself: JSON
  only (415 otherwise, an empty body passing), at most 16 KiB (413 beyond). The user is read again
  with its password and checked through users-permissions' `validatePassword`. One
  `strapi.db.transaction` holds the document service's deletes of the owned documents,
  `strapi.sessionManager('users-permissions').invalidateRefreshToken` and users-permissions'
  `user.remove`, since Strapi 5's queries join the transaction a callback runs in; the answer is
  the removed user through the content API's output sanitiser. The action is not a content type's,
  so `api-roles.json` lists it under `session`, which the bootstrap grants to every IR role other
  than public. The administrator's `DELETE /api/users/:id` is Strapi's own and unchanged.
- **Capability gaps (Strapi).** `accountDeletion` (downgrade), when the IR declares no role: the
  route is not served. Otherwise `accountDeletionAdminDelete` (downgrade), when some type is
  owned: an administrator's delete of a user, in the admin panel or through `DELETE /api/users/:id`,
  leaves the rows the user owns without an owner; and `accountDeletionRole` (downgrade), when the
  IR does not declare `authenticated`, the role users-permissions gives a new account: no grant
  gives it the action, so its users cannot delete their accounts until an administrator grants it.
  The Strapi storage layout of strapi-php adds account deletion to its users-permissions gap.
- **The owner is no role's to write (issue #136).** A role that may update rows it does not own could
  name itself the owner of one on the Strapi target, and then delete it with its account. Since
  Phase 122 that target drops every assigned field from every API write, as the Strapi API style of
  strapi-php does.

**Tests:** `ownedRelations` in `permissions`; on strapi-php, the routes, `UserController`,
`StrapiOwnedRows`, `StrapiAccounts`, the rate limit group, `config/camis.php` and DEPLOY.md pinned
and in goldens, regeneration idempotent; `scripts/php/AccountDeletionTest.php` (CI's
`account-deletion` job on sqlite, mysql and pgsql, over the `account-deletion` fixture) deletes an
account with its owned rows of a plain, a draft-and-publish and a localized type (both locales),
its sessions, tokens and roles, leaves another user's rows, sessions and tokens, sets a link to a
deleted row to null, reads no id from the body or query, and refuses no session, a blocked and an
unconfirmed user, a missing, wrong or non-string password, a form body, a throttled account (another
account keeping its turns), and a deletion a restricting key refuses, from a link to an owned row
or from a row naming the user (everything kept); the refresh cookie cleared; the administrator's
delete of a user who owns rows; the password setting off. On Strapi, the extension, the
`api-roles.json` session list and the bootstrap that grants it, and the gaps pinned and in goldens,
the copied runtime compiling under the generated project's tsconfig, regeneration idempotent; the
enforcement smoke deletes a member's account with its notes, leaving another member's.

## Phase 105 — a json field keeps `{}` apart from `[]` on the Strapi API style (`adapter-filament`)

Issue #139. On strapi-php a json field holding an empty object was answered as an empty list, at
any depth: `{}` came back `[]`, and `{"z":1,"modules":{},"a":{"y":{},"b":2}}` came back
`{"z":1,"modules":[],"a":{"y":[],"b":2}}`, in the create and update answers and every read. PHP
decodes a JSON object to an array, where an empty object and an empty list are the same empty
array and an object whose keys run 0, 1, ... is a list, and all three of the field's paths did so:
the request body (Laravel's `input()`), the model's `array` cast, and so the answer. Strapi keeps
them apart.

- **Writes.** A controller of a type that writes a json field reads its body through
  `StrapiJson::data($request, Serializer::JSON)`: the `data` that `input()` gives, with the value of
  each json field taken back from the body decoded with its objects as objects. `JSON` (generated
  in the serializer) names each json field's path: on the entry, in an embedded component, in a
  repeatable's items (`*`), in a repeatable inside those, and in a dynamic zone's items of the
  member holding it (`['__component' => uid]`). Nothing else in the body changes: a component, an
  item or a zone sent as `{}` is read as before.
- **Storage.** A json field is stored through `App\Casts\JsonCast` in place of Laravel's `array`
  cast, on both API styles: it reads as the array cast does and encodes as it does, but leaves
  Eloquent to compare the stored text, where the array cast compared two values by their arrays
  and took a change between `{}` and `[]` for none, which was then not saved.
- **Answers.** The serializer answers a json field from its stored text (`StrapiJson::read`),
  decoded with an object PHP would read as a list kept an object; any other object is an array, as
  the cast reads it.
- **Draft and publish.** Publishing copied the draft's stored columns through `forceFill`, which
  ran the json column's text through the cast again and stored it as a JSON string; the copy now
  takes the stored columns as they are (`setRawAttributes`).

Nothing changes for any other value: key order, numbers, `null`, scalars and lists at the top
level, and how an answer escapes slashes and unicode are as before. A json column keeps its key
order on SQLite (text) and PostgreSQL (`json`); MySQL's JSON column orders an object's keys itself,
as it did before, so the test compares key order on SQLite and PostgreSQL only and the kinds of
every value on all three. On MySQL the JSON column hands back normalised text, so a json field
sent in an update is written again even when unchanged, which is harmless.

**Tests:** `json-values.test.ts` (the JSON paths, the reads, the controllers, the cast, and
StrapiJson's decoding and restoring run by PHP) and goldens (`LayoutSerializer.php` new),
regeneration idempotent; `scripts/php/JsonObjectsTest.php` (CI's `json-objects` job over the
`json-objects` fixture, on sqlite, mysql and pgsql) sends bodies as JSON text and checks the create
and update answers and the single and list reads for a top-level and nested `{}` and `[]`, a mix,
keys that look like indexes, a list of empty objects, deep nesting, a string, a number and null, a
change between `{}` and `[]` saved, the json fields of an embedded component, a repeatable's items,
a repeatable inside each, a dynamic zone's item, an empty component and item read as before, and a
draft-and-publish type's draft and published version. SQLite and PostgreSQL ran locally; MySQL runs
only in CI.

Not done (the same loss, on paths this phase does not change):

- **Versions published before this change.** They hold a json field (and a blocks field) as a JSON
  string, and answer it as a string until the document is published again; there is no automatic
  repair, since a JSON string is itself a valid json value. DEPLOY.md's Upgrading section tells the
  operator to publish affected documents again.
- **Rows that stored `[]` where `{}` was meant** before this change cannot be recovered.
- **GraphQL.** A query reads an entry through the REST controller and decodes its answer to arrays
  (`StrapiGraphql::dispatch`), so a json field's `{}` is answered `[]`; a mutation's variables are
  decoded to arrays and sent on as JSON, so it writes `[]`.
- **The admin's MCP tools** (`StrapiMcpContentManager::create` and `change`) write through
  `fromWire` with the tool's arguments decoded to arrays.
- **Data transfer.** The export decodes a json column to arrays (`StrapiExport::json`) and the
  import decodes each archived record to arrays, so an archive carries `[]` for `{}` both ways.
- **The Strapi storage layout** answers a json field through its cast and writes it from the body
  decoded to arrays.
- **The Laravel API style** validates and stores a json field from the body decoded to arrays and
  answers it through the model's cast. Its admin and the Strapi API style's keep `{}` (JsonEditor
  reads the stored text and saves objects as objects), and an admin save now goes through
  JsonCast's comparison as well.


## Phase 106 — an account still to be confirmed signs in as a wrong password while accounts are hidden (`adapter-filament`, `adapter-strapi`)

Issue #140. With `CAMIS_AUTH_HIDE_ACCOUNT_EXISTENCE` on and email confirmation on, strapi-php told
whether an address had an account by registration and sign-in together: registering address X
with a password of the caller's own answers `{email, sent: true}` whether or not X has an account,
and an existing account keeps its password; signing in as X with that password then answered 400
`ApplicationError` "Your account email is not confirmed" when X was new, and 400 `ValidationError`
"Invalid identifier or password" when it was not. The emitted `AuthController::login`
(`users-permissions/auth.ts`) checked `confirmed` after the password whatever the setting.

- **Sign-in.** With accounts hidden an account still to be confirmed answers its right password as
  a wrong password and an unknown name do: 400 `ValidationError` "Invalid identifier or password",
  the same body byte for byte and the same headers, by address (in any case) or by username, and
  over GraphQL's `login`, which runs the same controller. With the setting off it answers Strapi's
  `ApplicationError` "Your account email is not confirmed", as before.
- **Throttle and time.** The sign-in turn is taken for the name given before any lookup
  (`StrapiRateLimits::refuseNamed`), so a refused sign-in to an unconfirmed account takes one turn,
  as a wrong password and an unknown name do, and the first attempt past the rate answers 429
  for each alike. Every
  sign-in already checked exactly one hash (`StrapiHashes::matches`, against the stand-in for no
  account); the unconfirmed one checks the account's own and hashes nothing again, so it takes the
  time a wrong password takes (the test compares the hash count and, at cost 11, the medians).
- **The other answers**, checked for the same oracle with the setting on: recovery
  (`forgot-password`) answers `{"ok":true}` for a registered, unconfirmed, blocked and unknown
  address alike; the confirmation resend `{"email": ..., "sent": true}` alike; a used confirmation
  code answers as an unknown one (400 "Invalid token"), and `reset-password` takes only a code; a
  registered address registered again in another case is the registered one (stored lowercased)
  and answers as a new address does, keeping its password, and one with spaces around it is
  refused as an invalid email whether or not it is known. `change-password` and `GET`/`DELETE
  /api/users/me` need a session that `StrapiActiveUser` refuses for an account still to be
  confirmed (one is issued by `reset-password` only to whoever holds the mailbox). None needed a
  change.
- **Blocked.** A blocked account still answers "Your account has been blocked by an administrator"
  after its right password, as Strapi does: a registration cannot set the password of an account
  that exists, and one that makes a new account blocked (a project allowing `blocked` among the
  register fields) makes it unconfirmed too, which answers first, so only whoever holds the
  password learns it, and they could sign in were it not blocked. A blocked account still to be
  confirmed answers as a wrong password.
- **Confirming.** A refused sign-in no longer says the account waits on its email. The intended
  flow: the client tells every refused sign-in to look for the confirmation mail and offers to send
  it again through `send-email-confirmation`, whose answer is the same for every address and which
  mails only an account still to be confirmed (within `CAMIS_ACCOUNT_MAIL_PER_HOUR`); following its
  link confirms the account, which then signs in. DEPLOY.md says so, in the setting's section and
  under Upgrading.
- **Strapi.** Strapi's users-permissions answers a taken address ("Email or Username are already
  taken"), an unconfirmed or blocked account after its right password, and a confirmed or blocked
  account's resend ("Already confirmed", "User blocked") each in its own words, and the generated
  project keeps them: equalising sign-in alone in the users-permissions extension would hide
  nothing while registration names a taken address, and hiding that means replacing registration
  and the resend and mailing a taken address instead, which the plugin does not do. The gap report
  says so on every project (`accountExistence`, a downgrade). The Strapi storage layout of
  strapi-php, whose own register and login answer Strapi's errors and do not read the setting,
  reports `accountExistence` too.

Unchanged: the setting off, the auth vectors CI records with it off, every answer without email
confirmation (registration cannot be uniform then, as Phase 96's notes say), the blocked error, and
what DEPLOY.md lists as still distinguishable apart from the unconfirmed error.

Not done:

- **The blocked error** stays told apart for whoever holds the password; hiding it would leave a
  blocked owner without a reason, and the operator may prefer that. A decision, not a gap.
- **Timing left as documented**: a new registration's insert, a stored hash of another cost (an
  imported account until its first sign-in), the first sign-in for no account after the cache is
  cleared (it makes the stand-in hash once), and account mail under mod_php or `artisan serve`.
- **The Strapi target and the storage layout** keep Strapi's answers (reported, above).

**Tests:** `scripts/php/AccountExistenceTest.php`, a new step of CI's `strapi-api` job that runs it
on the job's database (sqlite, mysql and pgsql), covers the issue's sequence (register a new and a
registered address with a chosen password, then sign in with it, equal to a wrong password and an
unknown address byte for byte, and the registered account keeps its password), GraphQL's login, the
setting off, the resend and a confirmed account signing in, the blocked cases, the throttle turns,
one hash check on every refused sign-in, the timing, recovery, the resend and used codes, and an
address in another case or with spaces; `users-permissions.test.ts`, `sessions.test.ts`
(DEPLOY.md), the auth controller's golden (regenerated, a second run unchanged), the Strapi target's
`account-existence.test.ts` and gap lists, and the storage layout's gap report. SQLite and
PostgreSQL 16 ran locally (`AuthSecurityTest.php` on SQLite as well); MySQL runs only in CI.

## Phase 107 — production settings: response headers, https, a content API throttle and camis:token (`adapter-filament`, `adapter-strapi`, `cli`)

Issue #142. A Strapi-API-style app prepared for a public shared host sent no security headers,
served plain http, throttled no content route, had no way to make an API token without a browser,
and its DEPLOY.md did not say how to run in production or where the document root cannot be
`public/`.

- **Response headers** (`core/http-security.ts`, static `CamisSecurityHeaders.php` and
  `config/camis-http.php`, both storage layouts). Every answer of Laravel's `api` middleware group
  (routes/api.php, Strapi's admin API in routes/admin.php, routes/transfer.php, routes/graphql.php,
  `/mcp`, routes/api-custom.php) gets `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and a `Permissions-Policy` denying
  sensors, camera, microphone, geolocation, payment and usb; a JSON answer (`application/json` or
  `application/*+json`) also gets `Content-Security-Policy: default-src 'none'; frame-ancestors
  'none'`; over https with `CAMIS_HSTS_MAX_AGE` above 0, `Strict-Transport-Security`
  (`CAMIS_HSTS_INCLUDE_SUBDOMAINS`, `CAMIS_HSTS_PRELOAD` opt in). Each header has its variable
  (`CAMIS_X_CONTENT_TYPE_OPTIONS`, `CAMIS_REFERRER_POLICY`, `CAMIS_X_FRAME_OPTIONS`,
  `CAMIS_PERMISSIONS_POLICY`, `CAMIS_CONTENT_SECURITY_POLICY`), an empty one sending none, and a
  header the answer already has is kept. HTML is excluded twice over: the Filament panel's pages
  are in the `web` group, which the middleware is not on, and the policy goes on JSON answers alone.
- **`CAMIS_FORCE_HTTPS`** (`CamisForceHttps.php`, default false), global middleware after
  TrustProxies: every URL the app builds is https (`URL::forceScheme`), a plain http `GET`/`HEAD`
  is redirected with 308 to the same URL over https, and any other plain http request is refused
  with 403 `ForbiddenError` "HTTPS is required" in Strapi's error body, since its body and
  credentials have already crossed in the clear and a client following a redirect would never
  learn it. `isSecure()` reads `X-Forwarded-Proto` only from a proxy `trustProxies` trusts.
- **Registration.** `camis scaffold` adds `patchBootstrapHttpSecurity`'s lines inside camis's
  middleware block in `bootstrap/app.php` (`prependToGroup('api', CamisSecurityHeaders)` after
  StrapiErrors, so it wraps the envelope's answers; `append(CamisForceHttps)`), guarded by
  `class_exists`; `camis build` warns with the lines (`warnUnpatchedHttpSecurity`) on an app
  scaffolded before, and every CI job of the Strapi API style patches it.
- **Content API throttle** (`StrapiRestThrottle.php`, `StrapiRateLimits::refuseContent`, Laravel
  storage). Off unless `CAMIS_REST_THROTTLE_PER_MINUTE` (in `camis.rest`) is above 0: then the
  content routes (index, show, writes, single types), uploads, `/users*`, the session's own routes,
  the roles and permissions reads, the plugin services, the routes Strapi opens with `auth: false`
  and `/graphql` (one turn per request) share a bucket per client address
  (`camis-throttle|rest|ip:<address>`), counted before the session's credentials so refusals count
  too. A request an API token authenticated (StrapiApiToken runs first) is not counted per address:
  `CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE` (default 0, uncounted) bounds it per token
  (`camis-throttle|rest|token:<id>`), so a scheduled ingester is not throttled as a browser.
  The credential routes keep their own buckets and are not wired; a route carrying a
  `StrapiThrottle` of its own (password change, account deletion) takes no turn. 429
  `RateLimitError` with `Retry-After` (already exposed through CORS) and `X-RateLimit-*`.
- **`php artisan camis:token {name} --type= --permissions=<JSON file> --lifespan=7|30|90|unlimited
  --description= [--regenerate]`** (`CamisToken.php`, with API tokens). It goes through
  `StrapiApiTokens::create`/`regenerate`, as the admin's page and `/admin/api-tokens` do (the same
  row, salted hash and encrypted copy). Read-only and unlimited by default; a custom token's actions
  are checked against `StrapiApiTokens::actions()`, the list the admin page offers (the admin API
  does not check them). The key alone goes to stdout, written even with `--quiet`; every message
  goes to stderr; any problem exits 1. A taken name is refused unless `--regenerate`, which gives
  the token a new key, applies the options given (keeping the others) and restarts its lifespan.
  No `--role`: an API token has no role.
- **DEPLOY.md** (`deploy.ts`). A "Production settings" section on every layout (APP_ENV, APP_DEBUG,
  APP_KEY, an https APP_URL, an atomic CACHE_STORE, storage/ and bootstrap/cache permissions), with
  on the Strapi API style the CORS origins (never `*`), "Response headers and https", and with
  Laravel storage `CAMIS_JWT_LIFESPAN`, "Content API throttle" and (with roles) "API tokens from the
  command line"; a "Document root at the app directory" section with the root `.htaccess`
  (documented rather than emitted: a generated file at the app root would overwrite one the host
  keeps there); an Upgrading bullet for the headers. `SANCTUM_TOKEN_EXPIRATION` was already
  described as not read, beside `CAMIS_JWT_LIFESPAN` (since Phase 96): nothing to correct.
- **Gaps.** The Strapi target reports `securityHeaders` (a Strapi project sends what
  strapi::security is configured with and reads none of the variables, sending no
  Permissions-Policy and redirecting no plain http) and `contentApiThrottle`; the Strapi storage
  layout reports `contentApiThrottle` (it serves the headers and `CAMIS_FORCE_HTTPS`; API tokens
  were already a gap).

Unchanged: every answer of a project that sets none of the new variables, apart from the added
headers; the credential throttles; the Laravel API style.

Not done:

- **Answers made before routing** (a CORS preflight, a 405 for a method the path does not take,
  such as `PATCH /api/books`, Laravel's maintenance 503, a body over `post_max_size`,
  `CAMIS_FORCE_HTTPS`'s own 308 and 403) and files the web server sends from `public/` carry no
  headers; the web server sets those. DEPLOY.md's Upgrading bullet says so. `CAMIS_FORCE_HTTPS`
  redirects a plain http health check too, and to the request's own host (documented, with
  `trustHosts`).
- **The Strapi storage layout's throttle** and **the Laravel API style** are left out (reported,
  and out of the issue's scope respectively).
- **runtime-phpstan** did not run locally: composer could not download larastan here (GitHub
  refused the unauthenticated download); CI's job analyses the four new runtime files.

**Tests:** `core/http-security.test.ts` (files on both layouts, the config evaluated by PHP,
golden `config.camis-http.php`), `users-permissions/rest-throttle.test.ts`,
`admin/token-command.test.ts`, `deploy-production.test.ts`, the Strapi target's
`http-security.test.ts` and gap lists, `scaffold.test.ts` (the patch, its idempotence, the
warning), and the regenerated goldens (file listings, `config.camis.php`,
`routes.unsecured.api.php`; a second run unchanged). `scripts/php/ProductionSettingsTest.php`, a
new step of CI's `strapi-api` job, boots the scaffolded app: the headers on an API answer, an
error, an unrouted path and the admin API, none of the policy on `/admin/login`, HSTS, an empty
setting, a route's own header, the redirect and refusal, a trusted and an untrusted proxy, the
throttle off, per address, per token and the credential routes apart, and camis:token (a custom
token reads books and is refused notes, the key alone on stdout, a taken name, rotation, each
refusal). It ran on SQLite locally with AuthSecurityTest, ApiTokensTest, StrapiAdminTest,
GraphqlTest and EmailApiTest; a served app (`php artisan serve`) was checked by hand with curl for
the same headers, the 429 with `Retry-After`, the redirect and refusal, HSTS behind a trusted proxy
and a key captured from `camis:token` reading and refused.

## Phase 108 — tagged releases: one camis version at major 0, strapi-plugin-camis on Strapi's major (`release`)

camis had no version (every manifest 0.0.0) and no way to cut a release; strapi-plugin-camis was
0.1.0 although it plugs into Strapi 5. Rule (Steve, 2026-12-12): camis and every app or package in
it start at major 0; the one exception is strapi-plugin-camis, whose major is Strapi's.

- **`@camis/release`** (`packages/release`): `checkReleaseVersions` (root, every `packages/*` and
  `apps/*` manifest share the root's version, at major 0; the plugin's major is the one its
  `@strapi/strapi` peer range starts from; every version is MAJOR.MINOR.PATCH[-PRERELEASE]),
  `parseReleaseTag`/`checkReleaseTag` (`vX.Y.Z` is camis, `strapi-plugin-camis@X.Y.Z` the plugin; a
  tag must name its manifest's version), `changelogSection` (a version's `## [X.Y.Z]` notes),
  `setManifestVersion` (rewrites the top-level version only, by text).
- **`pnpm release check [--tag <tag>]`, `notes <tag>`, `version <camis|strapi-plugin-camis>
  <version>`** (the last also updates the plugin's package-lock). CI's build job runs `check`.
- **`.github/workflows/release.yml`** on those tags: check, tests, notes from `CHANGELOG.md` (or the
  plugin's), a GitHub release (pre-release when the version has a `-`), the plugin's `npm pack`
  attached; `npm publish` only when the repository has an `NPM_TOKEN` secret (`next` for
  pre-releases). Steps in [`RELEASING.md`](./RELEASING.md).
- Versions now: camis 0.1.0, strapi-plugin-camis 5.0.0.

**Exit criteria:** `@camis/release` tests green; `pnpm release check` passes on master and fails
on a package with another version, a camis major above 0 or a plugin off Strapi's major.

---

## Phase 109 — camis notices when strapi-php changes (`strapi-php-oracle`)

**Why:** every Strapi vector camis checks was recorded from strapi-php, but nothing said which
strapi-php commit, and nothing checked them again. strapi-php moved on 2026-11-18 (a missing
relation target names locale `"null"`, as upstream) and camis did not follow.

**What:**

- `packages/strapi-php-oracle/strapi-php.json` records the strapi-php commit, its version, the day,
  the toolchain (PHP, the oracle's Composer packages, the newest Laravel 12 and Filament 5) and the
  suites verified.
- `scripts/replay.ts` builds the oracle in a strapi-php checkout (the fixture types from
  `strapiApiBundle`, only `strapi::` middlewares, strict relations) and replays all 31 suites, each on
  a fresh database set up as it was recorded: locales, role grants, a custom token, an imported
  archive and token tables, refresh mode, register fields, a mail sink, the webhook receiver and the
  stand-in OAuth provider with a fresh certificate trusted through a CA bundle. `oracle-hook.mjs`
  is `strapi-auth-hook.sh`'s strapi-php counterpart. `strapi-mcp-vectors.mjs --oracle` compares
  against strapi-php without re-recording.
- `.github/workflows/strapi-php-watch.yml` runs daily: unchanged, nothing; all verified suites pass,
  a self-merged pull request moves the record; a verified suite differs, a `strapi-php-drift` issue;
  the oracle cannot run, a `strapi-php-oracle-broken` issue. A failing suite the record never
  verified needs recording and is not drift.
- The replay's first run found the locale drift in five vector files; they and
  `StrapiRelations::resolveEach` now say `"null"`.

**Tests:** `record`, `outcome`, `compare`, `report`, `actions`, `runner-output` and `suites` (every
`*-vectors.json` is replayed or listed as not replayed). The replay ran locally against strapi-php
`3e98fbf`: 31 of 31 suites pass after the locale fix.

## Phase 110 — `camis upgrade`: apps follow camis

**Why:** `camis build` rewrites generated files, but an app scaffolded by an older camis also lacks
the scaffold's later patches and packages, and only warned about them. Nothing recorded which camis
built an app (hynding.net is pinned to commit `b55af6c`).

**What:** `packages/cli/src/commands/upgrade.ts`. A clean git tree is required; the changelog
between the app's version (`.camis/version.json`, or `--from`) and this one is printed; the scaffold
patch registry (`SCAFFOLD_PATCHES`, per storage layout) is applied to the files that lack it, missing
Composer packages are required, the project is rebuilt and the version recorded. `--dry` prints the
patch diff and per-file regenerated line counts; a failure after writes prints the git and
`migrate:rollback` steps back. Migrations run only with `--migrate`.

**Tests:** `upgrade.test.ts` (patch planning per layout, unrecognised forms, packages, changelog
range, line diff, dry run, version record, rollback hint, refusals) and `run.test.ts`.

## Phase 111 — Sitlab conformance: delete, owned links, the null locale and repeated file fields (`adapter-filament`)

Sitlab's conformance suite (13 fixtures recorded from strapi-php) ran against its CAMIS build and
found five places where the Strapi API style answered differently from strapi-php:

- **Delete of a document the caller cannot find answers 204.** strapi-php's collection-type
  controller deletes nothing and answers 204 when the document is missing or not the caller's.
  `destroy` now authorizes `deleteAny` on the model first (so a route without the grant still
  answers 403), looks the row up in the caller's scope, and answers 204 when there is none or the
  caller may not `view` it; only then `delete` is authorized and the row removed. Both storage
  layouts and both localized and plain documents follow it.
- **A delete clears the nullable keys that point at the row.** A foreign key with no `onDelete`
  that is nullable (`story_id` on scenes, arcs) is a RESTRICT in the database, and a delete failed
  as a 400. The generated controller now sets those columns to null and deletes in one
  transaction, as Strapi unlinks a relation when its target goes.
- **A relation the grant assigns is still checked for readability.** A body that names `owner`
  when the caller cannot read users answers `Invalid key owner`, as strapi-php's
  ThrowRestrictedRelations does; the assigned value is skipped only after that check.
- **The missing-target message prints `locale "null"`.** Strapi interpolates the locale into a
  template literal, so a null locale reads `null`, not an empty string. The vectors were updated.
- **A repeated multipart field keeps every value.** PHP's own body parser keeps only the last of
  repeated `files` fields; Strapi (koa-body) keeps a list. Apps now ship `public/.user.ini` with
  `enable_post_data_reading = Off` and a global `CamisRequestBody` middleware that parses
  urlencoded and multipart bodies itself (temp files cleaned at shutdown), and leaves a body PHP
  already read alone. Serve with `php -d enable_post_data_reading=0 -S` where `.user.ini` is not
  read (the built-in server reads it from the docroot only under CGI/FPM).

Tested by `controller.test.ts` (204 after the grant, inbound unlinks), `populate.test.ts` and
`validation.test.ts` (the assigned check), the regenerated goldens and vectors, and
`scripts/php/RequestBodyTest.php` (a new step of the boot workflow). `strapi-api-smoke.sh` now
expects 204 for a cross-owner delete and checks the note is still there. With these, Sitlab passes
12 of 13 fixtures; the last expects a repeatable's ids and order kept on write, which Phase 112
adds.

## Phase 112 — a repeatable keeps its ids and the order it was sent in (`adapter-filament`)

Strapi keeps a repeatable's items by id: an item sent with its id is that item, updated (a field
left out stays, an explicit null clears it); one sent without an id is new; one not sent is gone;
the items come back in the order they were sent. An id that is not one of the entry's items answers
400 `ApplicationError` "Some of the provided components in {key} are not related to the entity".
camis replaced every item on each write and read them back by id, so ids changed and the order was
the order of creation. Phase 36's "a write that sends the id back is accepted, the id ignored" no
longer holds for a repeatable on the Laravel storage layout.

Each repeatable's table (the Laravel layout only; the Strapi layout already has `order` in its join
table, and a zone member keeps its `position`) gains `_position`, a nullable unsigned integer. It
starts with `_` so it can never be a field's column (field names match `^[a-z][A-Za-z0-9]*$`), and a
repeatable may still have a field named `position`. The serializer writes each item's place and
id; `StrapiItems::sync` keeps the items sent by id, makes the new ones, deletes the rest and throws
the 400 for an unknown id, nested repeatables included. Reads order by `_position`, then `id`. A
row made without a place (the admin, a seeder) goes after the items already there; the admin
Repeater orders by the column. Import writes each item's place from the archive's order and export
reads it back in that order. `camis:schema-sync` adds the column to a site built before this.

Exit: unit tests and goldens; `ComponentIdTest.php` keeps ids, order, explicit nulls and the 400 in
the `strapi-api` boot job; Sitlab passes 13 of 13 fixtures.

## Phase 113 — security gaps (#147, #131) (`adapter-filament`, `adapter-strapi`, `ir-schema`, `cli`)

A security review of a deployed Strapi API style app (#147) and the IR's open security items
(#131) found places where the generated output was unsafe by default. Each fix started from a
failing test exercising the refused path.

- **Uploads and imports (147.1–147.4).** An upload is stored under a name camis makes (a slug of
  at most 180 characters and a random suffix). Its extension is one the content can be: the
  client's only when it is short and plain (`[a-z0-9]{1,16}`) and fits the type finfo detects in
  the bytes (or an Office/OpenDocument container's), else the detected type's own (ZIP bytes named
  `.mp3` are stored as `.zip`) or `txt` for text; a name that fits none is refused, and an image or
  PDF name on other content is refused. Names a host runs (`.php`, `.html`, … in any part, trailing
  spaces ignored) are refused whatever the type lists say; types a browser would run (svg, xml,
  js, …) are refused unless `CAMIS_UPLOAD_ALLOWED_TYPES` names them; a name over the column's 255
  characters is refused, not a 500. `camis:import` refuses dot-files, paths outside the assets
  folder and stored names it would not have made, and names each skipped row in its summary.
- **CORS (147.5).** One listed origin is no longer sent to every caller: each listed origin is an
  exact pattern, so only the asking origin is named and every answer varies by `Origin`.
- **Headers on every answer, debug off (147.6, 147.7).** `bootstrap/app.php` hands the app to
  `App\Support\CamisBootstrap` (a static file), which forces `app.debug` off outside
  `local`/`development`/`testing` once configuration loads, and applies `CamisSecurityHeaders` to
  every answer: the admin panel (with a page policy), Laravel's own errors, preflights and failures.
  HSTS is sent whatever the scheme the app sees. `camis upgrade` adds the lines.
- **Filament's export downloads (147.8)** answer 404 instead of a 500 (their table is not made).
- **The Strapi target (147.9)** configures `strapi::security` from the same variables and drops
  `strapi::poweredBy`; the rest stays the `securityHeaders` gap.
- **`public/.htaccess` (147.10)** is written for Apache: no dot-files, no script but `index.php`
  (the names the upload API refuses, one shared list), every upload as a fixed type, inline only as
  an image, a video or a sound, anything else as a download. Tested against a real
  Apache where one is installed.
- **Protected code (147.11, 131.8).** `camis build` records what it mirrors from `protected/`,
  deletes what it mirrored before and a project removed, and says when a protected file replaces a
  generated one. The record is not trusted: a path outside the output, not in plain form, or
  reached through a link is never deleted; links in `protected/` are named, not copied.
- **Scaffold versions (147.12).** `camis scaffold --laravel --filament --lock` pins the framework.
- **Errors (131.1)** a database that is down answers 503, not 400; **131.2** a guarded endpoint
  refuses a `Content-Encoding` body with 415; **131.6** throttle keys hold an HMAC of the address;
  **131.7** a pattern's `$` no longer passes a trailing newline (PCRE `D`).
- **Server-owned fields (131.3).** IR `writable: false` on a content type's own scalar field:
  Strapi's non-writable attribute, refused with 400 `Invalid key` by the Strapi API style, left out
  of the Laravel style's input and disabled in the admin form; `serverOwnedField` gaps where a
  target cannot refuse it.
- **Unique indexes (131.4).** The Strapi target gives a unique field a unique column where one row
  holds each entry; draft-and-publish, localized and component fields are `uniqueIndex` gaps.
- **Endpoint middlewares (131.5).** An endpoint names hand-written `middlewares`, run around its
  handler once the caller is let through (Strapi's `config.middlewares`, the Strapi API style's
  `CamisEndpoints`), imported back from `global::` middlewares, and named in the gap where an
  endpoint is not served.

Exit: unit tests and goldens in each package; `BootstrapSafetyTest`, `UploadSafetyTest`,
`ImportSafetyTest`, `DatabaseFailureTest` and the extended `AuthSecurityTest`,
`ProductionSettingsTest`, `EndpointsTest` and `EndpointGuardsTest` in the boot workflow.

## Phase 114 — relation conditions and modelling leftovers (#99, #100, #128) (`ir-schema`, `expr`, `permissions`, `adapter-kernel`, `adapter-filament`, `adapter-express`, `adapter-strapi`, `cli`)

Gaps found while building a real project on camis (Identgineer). Each fix started from a failing
test; what is not fixed is reported as a gap or left to its own issue.

- **Relation conditions (#99).** A condition reads `record.<relation>.<field>`: one hop, through an
  owning manyToOne or oneToOne, to a depth-0 field of the target (`MAX_RELATION_HOPS`,
  `relationPathVariables` in `@camis/permissions`). Ring 1 is unchanged: the path is one variable
  name, bound from the linked entry, left unbound when nothing is linked, so every operator denies
  (conformance vectors in `expr`). Validation refuses deeper paths (`relation_path_too_deep`) and
  unknown ones (`unknown_relation_path`). SQL scopes only take a path in the last operand of an
  `or`: Ring 1's `or` keeps an unbound left operand's error, SQL's `OR` would not. Filament (Strapi
  API style) scopes with `whereHas` and checks a policy on data read fresh from the relation; a
  create is checked by the new `store` ability on the written entry and an update re-checked after
  its write, in the write's transaction (`RelationConditionsTest` on SQLite, MySQL and
  PostgreSQL). Express reads linked entries per relation (`src/permissions/related.ts`,
  `smoke:relations`), also for an entry a polymorphic relation links. Strapi filters through the relation and populates it for reads; a create
  condition reading a path is an error gap, an update that may move it the `apiRelationPathMove`
  downgrade. The Laravel API style reports `laravelApiCondition`.
- **Unknown field keys and `json` bounds (100.1).** Field variants are strict: an unknown key is
  `unknown_field_key`. `maxBytes` bounds a json value's UTF-8 JSON (JSON.stringify's form: no
  slash, non-ASCII character or line terminator escaped, a number as JavaScript writes it, so 1e21
  is `1e+21`, -0.0 is `0` and 10.0 is `10`; PHP writes it so itself rather than with json_encode).
  Express (`src/values.ts`) and `StrapiValidator::json` refuse it, both tested against
  adapter-kernel's shared `JSON_BYTES_VECTORS` (PHP decoding each vector's own JSON text); Strapi,
  the Laravel API style and the Filament admin form report `jsonMaxBytes`.
- **Upload types (100.2).** On Strapi `config/plugins.ts` sets `plugin::upload`'s `security` from
  `CAMIS_UPLOAD_ALLOWED_TYPES`/`CAMIS_UPLOAD_DENIED_TYPES`, the project's outer bound. A media
  field's `mimeTypes` (exact, or `type/*`; extensions follow from the stored type, so the IR names
  none) narrow it per field: the Strapi API style checks each link where `StrapiRelations` reads it
  (API, GraphQL, MCP, component items) and an upload linking itself, and its picker lists and takes
  only those; the Laravel API style's admin upload takes only those. Where a field holds a path or
  text (Laravel API style API, Express) or narrows by kind alone (Strapi), `mediaMimeTypes` is
  reported. The files table's JSON columns are `jsonb`, so the picker works on PostgreSQL
  (`MediaTypesTest` on all three databases).
- **Relation `onDelete` (100.3).** `restrict | cascade | setNull` on an owning manyToOne or oneToOne
  (`setNull` only when optional; `invalid_on_delete` otherwise). A cascade deletes dependents
  whatever the caller's grants on them, as documented. Filament states it on the foreign key, and
  `GuardsDependents` on the linked model refuses (409) or cascades through each dependent's model in
  the delete's transaction (`OnDeleteTest` on all three databases); it is an error on Strapi's
  storage layout and where the linked type keeps drafts or locales. Express states it on the
  foreign key (`smoke:values`; SQLite's restrict refusal mapped to 409). Strapi's link tables
  already unlink (`setNull`); `restrict` and `cascade` were an error gap there: a document service
  middleware could not be verified against a booted Strapi here. Phase 115 applies them.
- **Create-only fields (100.4).** `writable: "create"`: the Strapi API style and Express refuse it
  in an update (`Invalid key`), the Laravel API style takes it on create alone, the admin form
  disables it on edit; Strapi (until Phase 116) and the Filament MCP update tool report `createOnlyField`. Field
  rules on Filament stay the `fieldRule` gap: a create-only field does not cover role-dependent
  access. Express now refuses a server-owned key as well.
- **Per-target protected folders (100.5).** `targets[].protected` replaces the project's folder for
  that target (one mirror record per output, so the two are not merged).
- **Strapi bootstrap (100.6)** seeds an admin permission only where its role lacks it.
  **Unreadable relation writes (100.7)**: `unreadableRelationWrite` for any target type, as Strapi's
  `removeRestrictedRelations` drops them.
- **Strapi API style leftovers.** `pagination[page]` saturates instead of overflowing PHP's int;
  deadlocks and serialization failures stay 400.
- **Express and Filament values (#128).** Express checks each value against its column's kind
  (`readValues`, `smoke:values` on all three databases) and maps foreign key failures to 400/409;
  unique texts are indexable string columns; the Laravel style's bound check requires a string;
  MCP `argumentsSchema` covers typed zones; generated Express projects typecheck.
- **Strapi REST limits.** The Strapi target's `config/api.ts` reads `CAMIS_REST_DEFAULT_LIMIT` and
  `CAMIS_REST_MAX_LIMIT` (25, 100), as the Strapi API style does.

Not done here, for its own issue: admin roles named after the API's `public`/`authenticated`
(100.6, by design every role has its admin copy).

Exit: unit tests and goldens in each package; `RelationConditionsTest`, `PaginationBoundsTest`,
`JsonObjectsTest`, `OnDeleteTest` and `MediaTypesTest` on all three databases; `smoke:relations`
and `smoke:values` in the Express boot workflow.

## Phase 115 — a relation's onDelete on the Strapi target (#155) (`adapter-strapi`)

Phase 114 left a relation's `restrict` and `cascade` an error gap on Strapi, so a project with both
targets (identgineer's `Event.property`, `ConsentRecord.property`, required relations) could not
build, and with nothing stated the targets disagreed: the Laravel app's foreign key restricts,
Strapi unlinks and leaves orphans.

- **One place every delete passes: a document service middleware.** Strapi 5 wraps each document
  service method in the middlewares `strapi.documents.use` adds (ctx: `uid`, `action`, `params`),
  so `delete` reaches it from the core controller and service (the content API), the Content
  Manager's `delete` and `deleteMany` (bulk, one transaction), account deletion's owned rows and
  any project code calling `strapi.documents(uid).delete()`; `publish`, `unpublish` and
  `discardDraft` are other actions, removing a version rather than the entry, and pass untouched.
  The users-permissions extension registers it, wrapping the plugin's `register`: every project
  loads users-permissions, whose register runs before any delete can, and a project's protected
  folder may well replace `src/index.ts` (whose roles bootstrap, and `config/middlewares.ts`'s
  endpoint guards, a protected copy drops just the same; `camis build` warns of each file a
  protected one replaces). The runtime is static TypeScript
  (`src/runtime/on-delete.ts`, copied with the marker to `src/on-delete/guard.ts`); the rules are
  data (`src/on-delete/rules.json`, by the type deleted, each relation by its API name: the
  attribute Strapi keeps it in). The users-permissions user service's
  `remove` deletes an account through the query engine (`DELETE /api/users/:id`, account
  deletion's `DELETE /api/users/me`), so the extension wraps the service factory and applies the
  rules into the user there. i18n's locales service deletes a locale (Settings >
  Internationalization) by deleting every entry in it through the query engine
  (`deleteAllLocalizedEntriesFor`); where a type the rules name keeps locales, an i18n extension
  wraps that service: each document with an entry in the locale has the rules applied as to a
  delete of that locale (restrict refuses with 409, cascade where it is the document's last
  locale), in one transaction with i18n's own delete. i18n's delete is one unbounded
  `deleteMany({ where: { locale } })` for each type with locales, so an entry another request adds
  to the locale after the rules were applied would go without them: the wrapper reads the locale's
  entries with locking reads until a pass finds none it has not applied the rules to (a cascade
  may delete entries of a type already read), and a lifecycle subscriber (`afterDeleteMany`,
  registered once per database) refuses with 409 ("changed"), rolling the whole delete back, when
  i18n's deleteMany of a type the rules name removes any other number of rows than that last pass
  locked. Locking the locale's row in `i18n_locale` would not do: Strapi creates an entry without
  reading that row, let alone with a lock. The check rests on lifecycles running, which Strapi
  lets code disable (`strapi.db.lifecycles.disable()`, a flag for the whole process). Strapi
  5.48's data transfer does: its local providers in the CLI's own process while `strapi import`/`export` runs, and
  `handleWSUpgrade` (`@strapi/data-transfer`) once a remote transfer's websocket opens, for push
  and pull alike, until it closes. The routes need a transfer token of that scope, which generated
  projects enable (`TRANSFER_TOKEN_SALT`), so a token's holder can make a locale's delete run
  unchecked during a transfer; the content API and Content Manager cannot turn lifecycles off.
  DEPLOY.md advises against deleting a locale during a transfer and against unneeded transfer
  tokens.
  i18n sends a metrics event inside its delete
  without waiting for it; the wrapped service's `count` waits for the delete's transaction, which
  it would otherwise run on once committed (an unhandled rejection that stops the server).
  The other deletes of content entries past the document service in Strapi 5.48's packages:
  data transfer's restore (`strapi import`, `strapi transfer`) and core's i18n migration, which
  on the boot after a type stops keeping locales deletes its entries in the other locales, and
  core's draft and publish migration (`disableDraftAndPublish`), which on the boot after a type
  stops keeping drafts deletes its draft rows through `queryBuilder(uid).delete()` (an entry never
  published goes whole); all three stay in the `onDelete` gap. The rest delete no content entry (admin users, roles, tokens and
  audit logs; content releases and their actions; review workflow stages; upload files and
  folders; history versions; sessions; users-permissions roles and permissions; a deleted entry's
  components), or go through the document service (the Content Manager's bulk delete; the draft
  and publish migration's `discardDraft`, a version's removal).
- **What a delete applies, as `GuardsDependents` does,** each relation in the order it is declared
  (a cascade first may delete an entry a later restrict would have counted). `restrict` reads the
  relation's link table for a link to an entry the delete removes (any version or locale of the
  dependent) and refuses with 409 before anything is deleted. The refusal is an `HttpError`
  (`@strapi/utils`, given its prototype as http-errors does, the class being abstract), so Strapi's
  errors middleware answers `{ data: null, error: { status: 409, name: "HttpError", message,
  details: {} } }`, the Filament target's Strapi API style body for its `ConflictHttpException`.
  `cascade` reads the links by id, 100 at a time, and deletes each linking document
  (`locale: "*"`, every version) through the document service, so its own rules apply; an
  `AsyncLocalStorage` set of the documents one delete has reached ends cycles; everything runs in
  one `strapi.db.transaction` (nested ones join it), so a refusal anywhere rolls the cascade back.
  The caller's grants on dependents are not asked, as on Filament: the option makes them part of
  the entry.
- **Drafts and locales.** A delete removes every version of the locales it names. Only the whole
  entry's delete cascades (a type without locales, `locale: "*"`, or the last locale left);
  `restrict` refuses a locale's delete while an entry links to that locale's entries (Strapi would
  unlink it) but nothing cascades from it, and Strapi unlinks what linked to it (`onDeleteLocale`
  for a cascade into a localized type). Unpublishing and discarding a draft apply nothing
  (`onDeleteVersion`: a dependent with no drafts links both versions and keeps the draft's link).
  The Filament target reports any onDelete into a type with drafts or locales as an error, a row's
  delete there not being its entry's; on Strapi the document service tells the two apart.
- **A delete its filters narrow.** Strapi's `deleteDocument` reads filters (and pagination) into
  its lookup, so a caller allowed them may delete part of an entry. `restrict` is checked as for
  the whole entry (refusing more, never less); a delete that cascaded yet left part of the entry is
  refused with a `ValidationError` (400) and rolled back. A delete naming no `documentId` is refused
  (400): Strapi would delete whatever its filters match.
- **Another request at the same time.** The delete's first read locks the entries it removes
  (`forUpdate()`, `SELECT ... FOR UPDATE`, on PostgreSQL and MySQL), and its reads of links and
  dependents are locking reads too, which on MySQL read past the transaction's snapshot. A link
  inserted after the lock waits on the foreign key check's lock of the entry and fails once the
  entry is gone; one inserted before holds that lock, so the delete waits for it to commit and then
  reads it (409, or the cascade takes it). On PostgreSQL the delete's own transaction runs at read
  committed (`SET TRANSACTION`, its first statement), whatever the server's default: at repeatable
  read its snapshot would predate the lock it waited for, missing the link committed meanwhile
  (the foreign key's cascade then failed with 40001 after Strapi had begun, a 409). The delete's
  filters are narrowed to the ids locked; before letting Strapi remove them it reads the
  document's entries again (in the locales it deletes), and one it did not lock (a publish's new
  version committed while it waited, another locale) starts it again; after, one found is refused
  with 409 and rolled back rather than left. SQLite serialises writes. Two deletes cascading into each other may deadlock: the one the database gives
  up (PostgreSQL 40P01, MySQL `ER_LOCK_DEADLOCK`, or a lock wait timeout) starts again, up to five
  times with a short random wait, while its transaction is its own and Strapi has not begun removing
  its entries (Strapi's middlewares run once a delete); otherwise it answers 409 ("This entry
  changed while it was being deleted: send the delete again."). No window remains for a delete
  through the document service or the user service.
- **Gaps.** No error remains for `restrict` and `cascade`; each such relation reports the
  `onDelete` downgrade for a delete past both places (a query engine call, a plugin doing so, a
  data transfer import, SQL), and DEPLOY.md says the same. `setNull` on a required relation stays
  the IR's `invalid_on_delete` error on every target.

Tests: `src/on-delete.test.ts` (rules, files, registration, a protected `src/index.ts`, API names,
gaps, goldens under `__golden__/on-delete/`, the emitted files compile);
`src/runtime/on-delete.test.ts` (the runtime on Strapi's own query engine and link tables, on SQLite
and, where CI's `on-delete-databases` job names them, PostgreSQL and MySQL, with a stand-in
document service built as 5.48's: restrict, rollback, cascades, cycles, batches, bulk, declared
order, versions, locales, narrowed deletes, a delete naming no entry, retries, the user service,
i18n's delete of a locale, and on the two servers, each at read committed and at repeatable read,
another request's link during the delete and before it, a publish and an entry added meanwhile,
two deletes cascading into each other); `scripts/on-delete-smoke.ts` boots the
fixture's project (`npm install` in CI, or `CAMIS_STRAPI_NODE_MODULES` offline; `tsc` then
`strapi start`) and checks each path over HTTP: the content API (a role without the grant refused,
the owner role's cascade taking events it may not delete, a cycle, declared order), the Content
Manager's single, bulk and account deletes, `DELETE /api/users/me`, `DELETE /api/users/:id`, a
shelf with drafts and locales whose box and crate keep it in attributes named apart, an
administrator's delete of a locale, and a narrowed delete. The fixture's contract also cascades from the event it names, and `OnDeleteTest` checks
that Filament applies the relations in the same order.

Exit: unit tests and goldens in `adapter-strapi`; the runtime tests on all three databases; the
on-delete smoke in the `strapi-enforcement-boot` workflow; `OnDeleteTest` on all three databases.

---

## Phase 116 — modelling gaps and protected files (#156, #160) (`ir-schema`, `ir-core`, `strapi-schema`, `adapter-kernel`, `adapter-strapi`, `adapter-filament`, `adapter-express`, `cli`)

Gaps found while building an app on camis: what the IR states that a target let through without a
gap, and what a project's protected file dropped without a word.

- **Protected files on Strapi (#156).** `GenerateOptions.protectedPaths` (the CLI lists the folder)
  tells the adapter which files a project replaces. What camis registers in a replaced file is
  registered by `src/api/camis-safeguards/index.ts`: Strapi's register of an API module runs
  whatever `src/index.ts`, `config/` and the plugins' extensions hold, after the plugins and before
  the database, the routes and the global middlewares are set up. The runtime
  (`adapter-strapi/src/runtime/registrations.ts`) leaves alone what the copy already does. Where a
  file enforces by what it is (a controller, a rules file, a middleware), nothing can stand in for
  it: `protectedRegistration`, an error located at the file, unless the target's
  `keptRegistrations` names it.
- **Read-only fields on Strapi (#160).** `runtime/read-only.ts` extends the Content Manager's
  document-manager service, which its forms, single types, clones and MCP tools write through: the
  form sends every attribute, so a value equal to the stored one is left out and another refused.
  Its content-types service answers with `editable: false` for a server-owned field. An entry's
  other locales are read with `findMany`: `locale: "*"` is every locale there, and one no entry is
  in to `findFirst`. An editor who may change a field and not read it gets one answer to every
  value, or the refusals would tell the stored one. The document
  service is not guarded, a project's own code being what writes such a field.
- **Trimmed text (#160).** `trim: true` is a property of a text field, not a Ring 1 expression.
  `TRIM_VECTORS` and `trimmedText` (`adapter-kernel`) define it; the generated TypeScript projects
  run that source and the Laravel app `app/Casts/TrimmedText.php`, compared over every code point.
  On Strapi a document service middleware trims before the validator, the controllers trim the body
  first so that a grant's condition reads what will be stored, and the admin form's model leaves out
  the checks that must not run on the text as typed.
- **Patterns (#160).** The IR's pattern is JavaScript's, read with the `u` flag where it names a
  character beyond U+FFFF or a Unicode property (`patternOf`).
  `strapi-schema/src/patterns.ts` writes one naming astral characters or properties without the
  flag (regexpu-core); `adapter-filament/src/patterns.ts` writes its shorthands for PCRE and
  reports what PCRE does not compile (regjsparser). Without the `u` flag JavaScript counts a
  character beyond U+FFFF as two, which PCRE cannot be made to: that difference is documented.
- **Plurals and the builtin user (#160).** `routablePlural` gives each target the same path, and
  ir-core refuses two types one path would serve;
  `adapter-kernel/src/builtin-user.ts` reports each field and rule a target's own users lack.

Exit: unit tests per package; the trimming and pattern vectors in JavaScript and PHP; the
safeguards smoke in the `strapi-enforcement-boot` workflow (a booted project protecting a copy of
each file camis registers something in).

---

## Phase 117 — accounts: sessions, credential changes, addresses, limits (#159) (`adapter-kernel`, `ir-schema`, `adapter-strapi`, `adapter-filament`)

A project that keeps accounts had to write by hand what the generated auth API leaves open: a
password change ended no session on Strapi (and an administrator's edit none on either target), a
sign-in checking the old password could outlive its change, a failed query's values reached the
log, and an address such as `"a b"@[127.0.0.1]` registered. Safe defaults need no request: ending
sessions, logs without values and strict addresses apply to every project (CHANGELOG says so as a
behaviour change). Everything else is asked for and changes nothing until it is.

**What says it.** Deployment settings, not the IR, for what differs between environments: the
session settings and limits are `CAMIS_*` variables that both targets read by the same name. The IR
says what is the project's own: a hook on the built-in User (`afterPasswordChange`, and the record
triggers, which reached no User before).

| Part | IR | Settings | Ring 2 |
|---|---|---|---|
| Sessions | – | `CAMIS_JWT_MANAGEMENT`, `CAMIS_JWT_LIFESPAN`, `CAMIS_ACCESS_TOKEN_LIFESPAN`, `CAMIS_SESSIONS_*` | `endSessions` |
| Hooks | `hooks[].trigger: afterPasswordChange`; triggers on User | – | the hook |
| Failed queries | – | – | – |
| Addresses | – | – | – |
| Limits | – | `CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR`, `CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR`, `CAMIS_ACCOUNT_MAIL_PER_HOUR` | – |

### Ending every session

A *credential change* is a write that changes an account's password or its address (compared
without case), whoever makes it: the owner, a reset, an administrator, the project's own code. It
ends every session the account has, and no sign-in may race it.

**Strapi.** users-permissions' default token is stateless, so there is nothing to delete. Each
account whose credentials have changed has a random *stamp* in a table of its own
(`camis_account_stamps`, registered as a model, as Strapi's own core store is; no content type, so
`strapi transfer`'s schema comparison does not see it, and no attribute on the user, which it would
refuse). A token carries the stamp current when it was issued, and is accepted only while it still
is. No clock is compared. An account with no stamp takes tokens that carry none, so upgrading signs
nobody out. With `CAMIS_JWT_MANAGEMENT=refresh` Strapi keeps a row per session: the change deletes
them, and an access token is accepted only while its session's row exists.

- The change locks the user's row, renews the stamp, writes the row and deletes the sessions in one
  transaction (users-permissions' `user.edit` is wrapped in one; the document service, which the
  Content Manager uses, has its own). A bare `strapi.db.query(USER).update()` outside a transaction
  renews the stamp both before the row is written and after.
- A request that signs in learns the stamp together with the row whose password it checks: a
  lifecycle on the user's `findOne` reads the stamp, then the row again, and only if the password
  and address are still those found is the stamp the row's. (A password's hash never returns to an
  earlier one, its salt being random.) The token carries that stamp, not the one current when it is
  issued.
- A session row (`generateRefreshToken`, `rotateRefreshToken`) is created in a transaction that
  locks the user's row first, and only if the stamp is still the one learned.
- A request that proves an old credential and then writes (change-password with the old password,
  reset-password with a code, a mail code stored for the address found) is refused once the stamp
  moved, so it cannot undo a change it raced. A change also clears an outstanding reset code.
- So is a request that edits or deletes the account it is signed in to, once the stamp its token was
  accepted with has moved: a `PUT /users/:id` in flight as the owner changes the password would
  otherwise take the account over. Laravel checks, holding the row, that the caller's token exists.
- Whatever holds the row to issue a session also writes it (`id = id`) on PostgreSQL. At repeatable
  read a change begun before a sign-in it waited for cannot see that session to delete it; the row
  written makes the database refuse the change instead. camis's own transactions run at read
  committed, the document service's edits and removals of a user (the Content Manager's) in one of
  them, and what a database refuses is answered 400, to try again, on both targets.
- A write by a filter finds its accounts first and locks them by id. A call on one account changes
  the one the engine's result names, which of several matches need not be the first found: only
  that one's stamp moves, is forgotten, or has hooks run for it.
- What a hook starts without waiting for it outlives the write's transaction, so the leave a change
  has to write its own stamp holds only inside that transaction.

The interleavings, S the sign-in with the old password and C the change:

| Order | Result |
|---|---|
| S reads stamp and row, C commits, S issues | the token carries the old stamp: refused; with sessions, refused at the lock |
| S reads the row, C commits, S reads the stamp | the row read again differs: a stamp no account has |
| S creates its session row, C commits | C waited for the row's lock, then deletes the session |
| C holds the lock, S creates its session | S waits, sees the new stamp, refuses |
| a refresh token rotates while C commits | either C deletes the child, or the rotation finds no parent |
| C commits, S reads | the old password does not match |

**Laravel.** Sanctum tokens and `strapi_sessions` are rows. A sign-in creates its token in a
transaction that locks the user's row and requires the stored password and address to be those it
checked. The User model's `updating` and `updated` events, registered by the generated provider,
delete every token and session, whichever code saved the model (both, since a save outside a
transaction can be seen between them); the auth endpoints, the API and the panel do both in one
transaction. SQLite, which has no row locks, takes the database's write lock with the transaction's
first statement. A sign-in's rehash of an unchanged password writes only over the hash it read, is
no change, and is left to the next sign-in where another write of the account comes first. In the Strapi-storage layout the token is Strapi's own JWT, and the app reads and
renews the same stamps.

**Hooks.** `endSessions(strapi, userId)` from `src/accounts/sessions` on Strapi, and
`App\Support\StrapiSessions::end($user)` on Laravel, end every session without a change.

### Hooks on an account

`afterPasswordChange` runs once the password is written, on the built-in User only
(`password_hook_not_user` otherwise), and gives the hook the fields it names, never the password or
its hash (`hook_field_secret`). It runs in the write's transaction, so one that throws undoes the
change; a mail belongs after the commit. camis's own listeners after a write run before the hooks,
and those before it after them, so a hook that throws leaves no session unended. The codes a target
keeps beside the password are fields of its own users, not the IR's: the adapter refuses a hook one
that is private there (`accountHookSecret`). The record triggers now run on User too, on both targets: Strapi subscribes to the
plugin's type, and Laravel observes the host's model. A hook on the User may name `id`, which it
needs to call `endSessions`. Express runs no hooks (its `hook` gap).

### Failed queries

knex and Laravel both write a failed statement with its values into the error's message, which is
logged and, on Strapi, answered to the client by users-permissions' own controllers. Both targets
now keep the statement with its placeholders and the driver's code, and drop the driver's text,
which quotes values on PostgreSQL and MySQL. A statement that may hold a value of its own (raw SQL
with a string, a comment) is withheld but for its first word, and a number written into one shows as
`?`. The error itself is changed, before
its first reader: on Strapi by a listener of knex's `query-error`, which runs before the caller is
given it; on Laravel by a reportable registered as the exception handler resolves, ahead of every
other. A job's exception in `failed_jobs` is Laravel's own and keeps them (DEPLOY.md).

### Addresses

`EMAIL_ADDRESS_VECTORS` in `adapter-kernel` hold both targets to one rule at registration and
wherever a user's address is written through the API: printable ASCII, at most 254 characters, a
dot-atom local part of at most 64, a domain of two or more LDH labels whose last is not a number.
ASCII is checked before lowercasing, since `K` (U+212A) lowercases to `k`. An account that already
has another address keeps it and signs in, and an update that sends it back unchanged passes.

Strapi checks it around users-permissions' controllers (register, the API's and the Content
Manager's create and update), its providers registry, and in a document service middleware, which
the admin's MCP server and a project's own `strapi.documents` pass; `strapi.db.query` is the
project's own to check, since users-permissions itself writes accounts by it. Laravel in its validation, the panel's form
and `StrapiProviders`. A provider's sign-in looks its account up by address, in lower case and as
the database's collation compares, so an address that only looks like an account's would sign in as
it: both targets compare the address found with the provider's themselves.

### Limits per account

They count beside the limits per caller address, by the same variables on both targets:

- `CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR` (off unless set): sign-ins per name given, from any address.
  Off by default because whoever knows a name can use its turns up and keep its owner from signing
  in; a project that faces guessing from many addresses sets it.
- `CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR` (off unless set): change-password and account deletion per
  account. The Laravel app also has its limit a minute per account, as before.
- `CAMIS_ACCOUNT_MAIL_PER_HOUR`: reset and confirmation mail per recipient. The Laravel app has it
  already (3 unless set); Strapi reads it where it is set.

An unknown name or address is counted as a known one is, so a refusal does not tell them apart.
Names are folded (case, width, accents) before they are counted. No folding is a database's
collation: MySQL finds `ada` by `a` + U+200B + `da`, which would be fresh turns at one account. So
where the limit is set, a name that finds an account whose own names fold to another finds none, and
is answered as an unknown one is. Counting by the account found instead would tell which names have
one. A mail over the bound is skipped and answered as one sent. Strapi counts in its process's
memory, as users-permissions' own limit does: by a digest of the name under a key of the process,
at most 100,000 a limit. Past that a hundredth goes, those asked least and longest ago first, so an
account at its limit is pushed out only by 100,000 names asked as often. Laravel counts in its cache.

### A protected copy of the extension

What the extension registers (`hideQueryValues`, `guardAccounts` with the hooks, `guardAddresses`,
`limitAccounts`) are functions of the Strapi instance, each run once per instance, so the safeguards
module of phase 116 registers them too where a project's protected copy replaces the extension. The
files under `src/accounts/` and `src/database/failed-queries.ts` themselves enforce: a protected copy
of one is an error unless the project says it keeps it.

### Left: the generated change of address

An account changes its address through a request that names the current password, a one-time link
mailed to the new address and a notice to the old. That is a surface of its own on each target (a
table of pending changes, three routes with their grants, GraphQL and OpenAPI, mail templates and
their settings, an IR option), and is not part of this phase. What it rests on is: `endSessions`, the
strict address, the stamp a change must still match, and the limits per account. Until then a
project writes it as hooks and endpoints.

Tests: `email-address-vectors.ts` in `adapter-kernel`, held to by both targets; in
`adapter-strapi`, `src/runtime/accounts.test.ts` (each interleaving held still on Strapi's own query
engine, on SQLite, PostgreSQL and MySQL at read committed and repeatable read),
`account-hooks.test.ts`, `failed-queries.test.ts`, `addresses.test.ts`, `limits.test.ts`, and
`scripts/accounts-smoke.ts`, which boots the generated project with either kind of token and sends
the races, the hooks, a refused insert, the addresses and the limit over HTTP; in
`adapter-filament/scripts/php`, `AccountSessionsTest`, `FailedQueryReportsTest` and
`AccountAddressesTest` on the three databases, `AccountIsolationTest` (transactions of its own, some on
two connections), `AccountHooksTest`, `AccountLimitsTest`,
`StorageAccountStampsTest`, and `scripts/account-race.mjs` against an app of several workers.

Exit: the unit tests and goldens; the runtime tests on all three databases; the accounts smoke in
the `strapi-enforcement-boot` workflow; the PHP tests and the races in `adapter-filament-boot`.

---

## Phase 118 — an account changes its address by a mailed link (#162) (`ir-schema`, `adapter-kernel`, `adapter-strapi`, `adapter-filament`, `adapter-express`)

`PUT /api/users/:id` writes any address a caller names, so a project that wants the new address
proved wrote the flow by hand, twice, on two sets of internals. A project now asks for it, and both
targets serve the same routes with the same answers. One that does not ask gets the bytes it got.

### What turns it on

The IR: `accounts: { "emailChange": {} }` on the document.

It adds routes, a content type, a table and grants, on every target alike, which is what the IR
says of a project; a target's config would let two targets of one project disagree. What differs
between environments is a variable both targets read by one name:

| Where | What | Unset |
|---|---|---|
| IR `accounts.emailChange.expiresInMinutes` | how long a link is good, 5 to 1440 | 30 |
| IR `accounts.emailChange.mails` | the texts, below | English ones |
| `CAMIS_EMAIL_CHANGE_URL` | the site's page a link opens | asking answers 503 |
| `CAMIS_EMAIL_CHANGE_PER_HOUR` | asks and resends an hour, per account | 5 |

The document must have the built-in User (`email_change_without_user`), and may not itself use the
names the flow takes (`email_change_name_taken`): the type `EmailChange`, its plural however it is
written, its table `email_changes`, the endpoints below and their routes, and `EmailChangeSent` and
`EmailChangeConfirmed`, which GraphQL answers with. The plural is checked where any two types' are
(`validateInvariants`), with that type among the project's.

### What it adds

`withEmailChange(bundle)` in `adapter-kernel` adds IR to the IR, before an adapter reads it, so
the routes, guards, migration, admin pages, private fields and deletion with the account come from
what already does those for any type. Only the three handlers are new, and they are generated, not
seeded: a project changes the texts and the settings, not the order of the checks.

- The type `EmailChange` (table `email_changes`), one row per account: `owner`, `newEmail`,
  `tokenHash` (the code's SHA-256, private), `expiresAt`. It serves list, read and delete, which
  look a pending change up and cancel it. The server alone writes a row, below.
- The endpoints, each with its declared guards (their `CAMIS_*_THROTTLE_PER_MINUTE` as any's):

| Endpoint | Route under `/api` | Body | 200 |
|---|---|---|---|
| `RequestEmailChange` | `POST /account/email-change` | `{email, password}` | `{data: {email, expiresAt}}` |
| `ResendEmailChange` | `POST /account/email-change/resend` | – | `{data: {email, expiresAt}}` |
| `ConfirmEmailChange` | `POST /account/email-change/confirm`, public | `{token}` | `{data: {email}}` |
| – | `GET /email-changes`, `DELETE /email-changes/:documentId` | – | the type's own |

- Grants, on the roles the IR declares: each but `public` calls the first two, and reads and
  deletes the rows it owns (`record.ownerId == user.id`), as each may delete its account. An admin
  role that reads every user reads every row, and one that deletes them deletes every row. With no
  roles, nobody could be granted it (Strapi) or anybody would be (Laravel), so it is not generated
  and reported (`emailChange`).

### Who writes a row

The handlers, and nobody else: whoever could move a row's `owner` would give that account the
address the row holds, by a link mailed to themselves. `writable: false` does not hold a relation,
so the type refuses every write as a whole, with 403 `A change of address is written by the server
alone`. Deleting one, which is a cancel, stays.

- **Strapi**: the document service refuses `create`, `update`, `clone`, `publish`, `unpublish` and
  `discardDraft` of the type, which is what the Content Manager and any content API route write by,
  whatever the caller's role, a super admin's included. The row's `accountStamp` is besides a hash
  of the account's id with its stamp, so a row moved by a database client or a transfer confirms
  nothing for another account. Every account that never changed a credential has the same, empty
  stamp, so the stamp alone would not tell them apart.
- **Laravel**: the `EmailChange` model refuses to be saved, by a full-access API token's GraphQL
  mutation, a hook or the admin. The runtime and a data transfer write by the query builder.
  A row has no stamp here, so one moved by a database client is the client's doing.

### The answers

`EMAIL_CHANGE_VECTORS` in `adapter-kernel` are a script of requests, answers and mails that both
targets' jobs run over HTTP.

| Case | Answer |
|---|---|
| no session, or an API token | 403 `Forbidden` |
| an address not to give an account (`EMAIL_ADDRESS_VECTORS`) | 400, on `email`; not counted |
| over the account's hour, asks and resends together | 429 with `Retry-After` |
| a wrong, missing or empty password, or one over 4096 bytes | 400 `The provided current password is invalid`; counted |
| the account's own address | 400, on `email` |
| nothing pending to resend | 404 `No change of address is waiting` |
| a code used, replaced, expired, guessed, malformed, or whose address was taken since | 400 `This link is not valid, or has expired` |
| no link URL, or a failed query or mail to the new address | 503, nothing kept, logged by its reason alone |
| a failed notice to the old address | as if it was sent, logged by its reason alone |
| a deadlock or serialization failure with a write of the same account, after the last of 8 tries | 503, the link good still (Laravel); 400 `The account was changed at the same time: try again` (Strapi) |

An address another account has, as its address or its username, is answered as a free one and a row
kept for it; it is sent a notice in place of the link, so no code exists that would confirm it. All
answers of the handlers are `no-store`. Nor does the time tell: neither target has an index on the
address in lower case, and the host's table gets none, so the lookup counts the accounts that have
it, which reads them all either way, where one that stopped at the first match would answer sooner
for an address in use. It runs before the account's row is held; confirming asks again with it held.

- **The code** is 32 random bytes, only ever in the link mailed (`<url>?code=<code>`). The page
  there posts it back, so a mail scanner following links changes nothing. The URL must be https, or
  http to this machine, without query, fragment or credentials.
- **Asking** checks the address's form, takes a turn, then checks the password, by one hash check.
  A new ask replaces the row and its code; so does a resend, which does not tell the old address
  again. Where `CAMIS_ACCOUNT_MAIL_PER_HOUR` has been reached for the new address the mail is
  skipped and answered as sent, and a link already sent to it stays good.
- **The old address** is told of the ask and of the change, and neither waits for it: a mailbox
  that refuses the notice is one its owner has lost, which is a reason to change the address. Were
  the change refused, the account would stay with whoever is given that mailbox next. The notice
  proves nothing: the session, the password and the code do.
- **Confirming** holds the account's row, deletes the pending row and, only if it was there to
  delete, writes the address (`confirmed` with it, and the username where it was the old address).
  That is a credential change (phase 117): every session ends, reset and confirmation codes go. The
  old address is told once it is committed.

### When a pending change dies

With any credential change, whoever makes it, in the same transaction. Asking stores its row
holding the account's row, and only while the credentials are those it checked. The order of the
locks is everywhere the account's row, then its change's. An expired row is deleted by the next ask
of any account, a hundred at most each time, and each day by a sweep (phase 120).

Deleting an account on Strapi (`DELETE /api/users/me`) begins again, up to five times, when the
database gives it up over a lock. The project's delete hooks run again with each attempt, so one that
mails or calls another service may do so more than once; what it writes to the database is undone.

- **Strapi** renews the account's stamp with each such change. A lifecycle on the stamps deletes
  the account's row with it. The row also holds the hash above (`accountStamp`, private, a column
  Strapi alone has), compared on confirming: during a data transfer Strapi runs no lifecycles.
  Deleting accounts locks them by id first, then deletes their rows, and an ask that began before
  finds its account gone; rows left without an owner are deleted with the expired ones. Strapi has no unique index on users, so confirmations of one address, in however many
  processes, lock every pending row of that address first and check it again. A registration at that
  same moment is not held off, as two registrations are not.
- **Laravel** deletes it beside the sessions (`StrapiAccountCredentials`), and the table's foreign
  key deletes it with its account, whoever deletes that. Any other write past Eloquent ends neither. The unique index on `users.email` decides between two that take one address.

### On each target

- **Strapi**: the handlers are `src/accounts/email-change.ts`, behind generated controllers, sending
  by the email plugin. DEPLOY.md has the settings. A protected copy of the users-permissions
  extension loses the lifecycle, so `camis-safeguards` registers it then, as phase 117's.
- **Laravel, Strapi API style**: `App\Support\CamisEmailChanges`, behind `CamisEndpoints`, sending
  by Laravel's mailer. The OpenAPI document has the three routes beside the type's; GraphQL has
  `requestEmailChange(email, password)`, `resendEmailChange` and `confirmEmailChange(token)`, with
  the same throttles, and the type's own query and delete.
- **Strapi storage layout**: the Strapi app serves the flow and owns the table; the Laravel app
  routes no endpoint there (the `endpoint` gap), and its credential changes renew the same stamps,
  so a pending change dies with them.
- **Laravel API style, Express**: neither has these accounts. A gap (`emailChange`), and nothing
  is generated.

One answer differs, as it does for any type: `DELETE /email-changes/:documentId` of a row the caller
may not see is 404 on Strapi and 204 on Laravel. Neither deletes it.

**The table.** Strapi makes it from the schema as it boots; Laravel by the type's migration. An
existing project takes it as any new type. Once a project no longer asks for the flow, Strapi drops
the table as it starts, as it does any removed type's; Laravel keeps it, as a migration that ran is
never taken back, and its foreign key still lets accounts be deleted. Nothing there ends a waiting
change with a new password any longer, so a link would work again if the flow came back within its
lifetime (a day at most). The row binds to nothing that tells: the password's hash is all a change of
password is sure to alter, and it may be put through no fast hash. So the build that stops the flow
says to empty or drop the table, and how (DEPLOY.md of a build with the flow says it too). It is dropped by hand,
with its migration's record: a migration that drops it would take the table of a flow turned on again.

**The admin** sees the type as "Email change": the address, the owner and the expiry, to read or
delete; nothing can be created or edited there, whoever asks. It lists addresses, so it is for those
who see the users: on Strapi the stock Editor and Author, whom Strapi gives every type at its first start, get no
permission on it, as they get none on the users, and any role can be granted it by hand; on Laravel
a role has it as it has the users. As with any private field, each target's admin also
shows the hash of the code (Strapi's that of the stamp too): neither opens a link.

### Texts

`mails` has four, each `{subject, text}`, plain text so that no address is read as markup: `link` (to the
new address), `taken` (to one in use), `asked` and `changed` (to the old address). Each may name
`{{site}}` (the link's host); `link` must name `{{url}}` in its text, and no other may; `link` and
`asked` may name `{{minutes}}`, `asked` and `changed` `{{newEmail}}`. A subject names `{{site}}`
alone. Any other name is refused (`email_change_mail_placeholder`), so `taken` cannot say more than
it should. They are in the IR since both targets send them.

### What a hook sees

No new trigger. The confirmed change runs a hook on User (`beforeUpdate`, `afterUpdate`) in its
transaction, so one that throws keeps the old address and the link. `EmailChange` is not in the
project's document, so no hook, policy or role names it. No webhook tells an address nobody has
proved: the server's own writes send none, and those that do, an owner's cancel or an
administrator's delete, are sent as any type's are but without `newEmail`.

## Phase 119 — generated Strapi projects on a current Strapi (#165) (`adapter-strapi`, `cli`)

Generated projects were on Strapi 5.48.0. On PostgreSQL an update that finds its entry deleted by a
request beside it returns nothing; 5.48 then read the entry's `id` in a promise no one awaits, to tell
webhooks, and Node.js ended the process. SQLite runs one transaction at a time, and MySQL's repeatable
read answers the update from its snapshot, so neither shows it.

**The release.** The fix is in 5.59.0 (`@strapi/core`'s `events.js` catches and logs it). The project
is on 5.67.0, the newest a week old when chosen: long enough for a bad release to be withdrawn. The
pins are in `skeleton/templates.ts`; `@strapi/database` and `@strapi/utils`, which the runtime tests
run on, move with them (a test compares).

**One release in a project.** Strapi's packages name `@strapi/admin`, and that one
`@strapi/data-transfer`, only as peers of `^5.0.0`. npm fills a peer nothing else pins with the newest
5.x, so a project pinned to 5.67.0 got an admin panel of two releases. Both are dependencies now, and the
enforcement smoke reads the lockfile it made.

**What the runtime rests on, compared between the two releases:**

- *Relations.* The document service maps a row id to the version of its document in the written
  entry's own status, where both types draft. `writePlan`'s refs and the holders of an exclusive link
  are therefore decided on every version of the document (`withDocuments`), as a documentId's are.
- *Accounts.* `user.add` and `user.edit` go through the document service, so the runtime's own
  transaction holds a savepoint. Strapi keeps handing that savepoint to work a hook leaves behind,
  which then fails: DEPLOY.md says a hook awaits. The document service also tells every webhook of
  these writes, with what each related entry holds: a guest's forgotten password sent another's private
  entry through an inverse relation. The default stays 5.48's (`runtime/account-webhooks.ts`): a write
  by the user service is sent only to a webhook naming the type in its `contentTypeEvents`, its related
  entries cut to their ids. The webhook runner is wrapped, not the event hub, which the audit log
  listens to; a Content Manager edit goes out as it did. Strapi sends the event after the outermost
  transaction commits, outside the service's call, so what the write leaves for then is marked too.
- *Sessions.* `generateRefreshToken`, `rotateRefreshToken` and the rows are as they were. Each refresh
  leaves its row, `rotated`, naming the next; the new routes and the logout end one row, which leaves
  the tokens before it and after it. So `invalidateRefreshToken` and `revokeSessionById` are wrapped
  too: they hold the account's row, as a refresh does, and end every row of the sign-in.
  `GET /api/auth/sessions` and `DELETE /api/auth/sessions/:id` reach the caller's own only
  (`accounts-smoke.ts`), and a session ended there is refused at once.
- *Uploads.* `GET /api/upload/files/page` populates as the list does, so it is guarded alike. No grant
  gives it, nor the two folder routes. `folder` in an upload's body stays refused.
- *Content Manager.* Every write, its MCP tools' too, still goes through the document-manager service
  the read-only fields wrap, but for restoring a version from content history, a gap reported before.
- *Admin permissions.* The boot now deletes a stored permission that lacks every property its action
  takes. The roles' copies named none, which on a type that keeps locales is both `fields` and
  `locales`: seeded and deleted at each boot. `runtime/admin-properties.ts` names them as Strapi's own
  admin does, and names a component's fields within it, as the boot rewrites them. A row is still known
  as camis's in the forms Strapi leaves it in: rewritten fields, or the default locale given to the
  rows of a type that began to keep locales.
- *Other locales.* The permissions manager takes out of an answer what a role may not read, except in
  `localizations`, which the Content Manager loads whole after each write and for a single type. With
  its permissions kept, a role that may read one field would read the other locales' rest.
  `runtime/localizations.ts` cuts them to where they are, in the manager itself, which every route of
  the Content Manager, its MCP tools and the releases answer through. It is in a project whose roles
  are seeded and which has a type that keeps locales, and it is the same for every administrator.
- *Unchanged:* the API tokens' strategies and types, the parameters the content API takes, the
  options of a populate, the rate limit's key, the users-permissions sync.

**Left as Strapi has them.** create-strapi now turns on `rest.strictParams`, `documents.strictParams`
and `documents.strictRelations`, refresh tokens in cookies and lists of upload types in a new project;
each would change what an existing project answers, so none is taken over. The MCP server gained
tools for the media library, under the administrator's own upload permissions; it stays off unless
`server.mcp.enabled` is set.

**The Strapi API style** keeps its recorded answers. Its vectors, sent to a Strapi 5.67.0 and a 5.48.0
project, differ between the two mostly in sessions, sign-in providers, populates and MCP; there the
recordings, from strapi-php, already answer as 5.67.0 does. Where 5.67.0 and strapi-php still differ
(the order of errors, a few messages, an unknown block's 500, MCP's metadata), strapi-php stays the
reference: the daily replay compares with it.

**Tests.** `scripts/write-race-smoke.ts` sends the race, with a webhook listening, and runs in the
`strapi-enforcement-boot` workflow on each database; it fails on 5.48.0 on PostgreSQL.
`scripts/admin-roles-smoke.ts` boots a project five times, once with the rows an earlier camis seeded,
and works as an administrator of each role; `accounts-smoke.ts` has the sign-ins and the webhooks.

**Next.** 5.68.0 was two days old. It hardens what a project stands on (a component's items sent as
JSON strings, keys of raw database queries, the Content Manager's output), so the pins are to move to
it once it has been out a week or two, with the comparison above made again.

## Phase 120 — what a waiting change of address leaves behind (#167) (`adapter-strapi`, `adapter-filament`)

**A daily sweep.** A waiting change holds an address nobody proved, and only an ask deleted the
expired ones: in an app nobody asks in, they stayed. Each target now deletes them at 03:41 too, by
its own scheduler: every row whose time is past, each by itself, so that the sweep waits for no two
rows at once. A row that cannot be deleted is left for the next sweep, the others go, and the log says
so without the address; the task itself never fails, so the scheduler's others run.

- **Strapi**: `strapi.get("cron").add(...)` from the register, as Strapi's own daily tasks. Not
  `cron.tasks` of `config/server`: it is run only where the project set `cron.enabled` (off by
  default), and the file may be the project's own.
- **Laravel**: `CamisAuthServiceProvider` adds the task to the `Schedule` as it is resolved. Not
  `routes/schedule.php`, which a project may have written. As the IR's schedules, it needs
  `schedule:run` called every minute (DEPLOY.md).

**A table `email_changes` that was there before** (Laravel). A project whose own flow kept a type of
the same name has the table, often by a migration of the very same file name, so the generated one
never ran: each ask answered 503 for a column nothing writes, and no cascade deleted the row with its
account. The generated migration now passes over a table that exists, and
`9999_12_31_000002_replace_earlier_email_changes_table` drops it and makes it anew, once per
database. Rows under the flow's own columns are links good for minutes, and are not carried over: only
the earlier flow knew which of them a new password had ended. A table of other columns may hold
anything, an audit say: with a row in it the migration throws before it changes anything, naming the
rows, the columns that differ and what to do, and runs once the table is emptied. `camis:schema-sync`,
which compares columns and keeps rows, runs a `replace_` migration that has not run before it compares.

**A deadlock** (Laravel). `CamisAccountRow` answers what the database undid for another's work with
400 `try again`, which whoever follows a link cannot act on. A confirmation, and an ask or resend,
now begins again, up to 8 times as Strapi's does, after a short random wait, and for ten seconds at
most since each wait for a lock may be long. The locks are taken in the same order. After the last
try the answer is 503: nothing was written, so the link is good.

**Tests.** `EmailChangeTest.php` (the sweep) and `EmailChangeDatabaseTest.php` (the table, the
retries, a deadlock with another process) run in the email-change job on each database; Strapi's
sweep in `runtime/email-change.test.ts` on each, and by Strapi's own cron in `email-change-smoke.ts`.

**A logout with another sign-in's cookie** (Strapi, refresh mode). Strapi 5.67 ends the session of the
refresh token sent along rather than the access token's, and looks for it among the caller's: with
another tab's cookie the caller stayed signed in, with another account's nobody was signed out, while
the cookie was cleared. The guarded auth controller now ends the access token's sign-in always, and
the refresh token's too. Among the caller's own any token names it, spent or not, as the caller may
end any of them by its id. Another account's is ended by a valid token alone: it is that sign-in's own
secret, whose holder could refresh and sign out of it anyway, and with the cookie cleared nobody
would be left to end the session. A token another refresh has spent by then proves nothing, so that
sign-in goes on. `scope: "all"` and `deviceId` end what Strapi's do. All three are ended before
Strapi's own action, which logs a failure, clears the cookie and answers 200 with the session alive:
here the error is the answer. strapi-php ends the access token's own alone and keeps the other's
cookie, so nothing is left behind there either.

**An app scaffolded anew on each deployment** (`cli`). Sanctum's and Spatie's migrations are published
under the time they are, and `migrate` knows a migration by its name, so the second deployment created
their tables again and failed. `camis scaffold filament` now renames both (`published-migrations.ts`):
after camis's create migrations, which do not need them, and before any a project dates. A database an
earlier build migrated has them under that build's time; there they do nothing, up or down, as the
migrations table says they ran. Going by that record rather than by the tables tells a finished run
from one MySQL left half done, and no row of it is rewritten; and undoing the deployment does not drop
roles an earlier one made. Every command of the scaffold is given a database in memory, as composer's
`create-project` ends with a `migrate` of the skeleton's own. `rescaffold.sh` scaffolds twice and
migrates one database with both, on each of the three.

**The cache tables on Strapi's storage** (`cli`, `adapter-filament`). That accidental `migrate` was
also all that made Laravel's `cache` table there, and only where the environment named Strapi's
database at that moment. Laravel's default `CACHE_STORE` needs it, so each sign-in answered 503. The
operator now runs the skeleton's one migration of it (`--path`), on a database known by then, as it
may not have been to the scaffold. Strapi drops only tables it once kept a type in, so it leaves
these. The crosscheck deploys the app by the commands of its own `DEPLOY.md`, on each of the three
databases, and boots Strapi with a type more after.

## Phase 121 — every migration can be undone (#169) (`adapter-filament`)

`MigrationsRoundTripTest.php` runs an app's migrations one by one, noting the tables, columns, indexes
and foreign keys before each, and rolls them back one by one: each `down` has to leave what its `up`
found. Then all at once, and up again. It knows no migration by name, so one added later is held to it
too. It runs on each database in the jobs `boot` (the Laravel API style), `strapi-api` (the widest
Strapi one) and `rescaffold` (what `camis scaffold` publishes, and the change of address). Only the
username's failed, on SQLite, which drops no column an index names. MySQL keeps the index it made for
a foreign key when that goes (`add_…_foreign_keys`): it hinders nothing, so there it is left out of
what is compared.

`MigrationsRollbackRowsTest.php` has the two migrations whose rows do not fit the schema before them.
Accounts without a password are refused, since camis cannot give them one (the migrations after it are
undone by then, which the message says); admin tokens go, since without their kind they would open the
content API. SQLite and MySQL keep what a cut-off rollback did, so the downs of the username and the
admin tokens drop only what is there. Nothing else a migration did not add is lost, but for the
milliseconds of the users' and roles' timestamps, which the earlier columns cannot hold. Undoing
`replace_earlier_email_changes_table` still brings nothing back.

## Phase 122 — what a role or a token reaches past its grants (#111, #113, #115, #136) (`adapter-strapi`, `adapter-filament`, `permissions`)

Each was reproduced on a booted project first, on Strapi 5.67.

**A polymorphic populate (#111)** no longer leaks. Since the issue was written against 5.48,
Strapi's sanitizer rewrites a populate of a polymorphic relation to the types its caller may `find`,
and drops a list it can read none of: 145 forms of the request (a file's `related`, zones,
components, a single type, `/api/users`, the upload API, the answers of writes) showed a token
scoped to one type nothing of another. `api-tokens-smoke.ts` asks a project without roles for a
dozen of them, so a Strapi that goes back on it is noticed. What is left of the issue is the next one.

**A filter inside a populate (#113)** told more than the issue says. Strapi checks the query's own
filters and sorts against the caller's grants, and those inside a populate against none: any caller
who may read an entry could ask, guess by guess, for a value of an entry of any type it links to,
and not only for a user's role. `runtime/populate-filters.ts`, in every project as
`src/content-api/populate-filters.ts` and registered by the users-permissions extension (or the
safeguards module, where that extension is protected), has Strapi's own `throwRestrictedRelations`
visit them, after `contentAPI.validate.query`: one place, which the core controllers,
users-permissions' and upload's all call. No router changes, so an import of the project reads the
same IR. On a route open to anyone (`auth: false`) Strapi's core controllers hand the validator an
empty `auth`, which may `find` nothing: Strapi refuses every filter through a relation there, and
this every one inside a populate. A query validated without an `auth` (a plugin's action on a route
the project opens, its own code) is held to the same inside a populate; its own filters Strapi
checks for no one, and a booted `user.find` opened so answers a populate of `role` outright, so what
it tells is its opener's choice.

**Custom API tokens (#115).** `api-custom-tokens.ts` opens a served type's actions to them:

- none where the reach graph leads to a file or a polymorphic relation. Strapi 5.67 narrows those,
  but camis's own rules do not, and they are what says so for the roles too;
- otherwise each action no restricted role holds under a condition, and no update or delete of an
  entry read under one. A token is no user, so no condition can be decided for it, and a role's
  condition that a token went past would be one in name only;
- on a single type, which Strapi's own controller answers, nothing if it reaches a type read under a
  condition, and no update if a relation of it shows at the other end.

At run time the token is a caller of its own kind, neither a role nor unrestricted: its query and
body are checked as a role's are, a type closed to it is empty in a populate, a filter or a write's
answer, a sort through it is 400 and a link to it 403, whether the entry exists or not. It writes no
inverse any role is refused. Strapi has checked its scopes before, and checks its populate, filters
and links against them, so it never gets more than Strapi alone would give. What it is refused, what
it cannot be held to (`GET /api/users` is the plugin's own) and that a full-access or read-only
token is held to no condition are in the report, one `apiCustomToken` entry each.

**The owner (#136).** `withoutAssigned` drops what any grant on the type assigns, whoever writes,
and a role creating a row fills only what its own grant assigns. `writesUserRelation` leaves those
relations out, so `user.find` goes to no role on their account; the bootstrap's record revokes it,
and its log names the role and what was taken. The record holds actions and no rows, so an
administrator's tick made in place of camis's own is taken once too, and kept when made again.

The relation has another side: users-permissions' `POST` and `PUT /api/users` write any attribute of
the user's, an inverse too, for whoever may write users (an admin role, a token).
`runtime/owner-inverses.ts`, in a project where an assigned relation has an inverse, drops it from
both bodies, and from a registration's where the project's `allowedFields` lets it through. An
assigned relation is a to-one one to the built-in user, so no other type, component or route holds
its other side; the Content Manager is an administrator's, and stays. The Laravel targets'
`UserController` writes named columns alone.

**The Strapi API style of the Laravel target (#115)** acts for a token's scopes with no user, and so
past every condition, a custom token's request included. That stays, and is reported: `permissions`
words what both targets say of a token (`token-gaps.ts`).

**Tests.** The runtimes on Strapi's own validators and on the fake core controller; the decisions
per type in `api-custom-tokens.test.ts`; `api-tokens-smoke.ts` on a booted project, on each
database, and `enforcement-smoke.ts` for a manager who tries to take a note and leave with it.

## Phase 123 — many-to-many relations that shared a name (#170, #110) (kernel, Filament, Express)

`many-to-many.ts` in `adapter-kernel` is the one place that names a many-to-many's table, keys and
order columns on Laravel's storage layout and on Express; each adapter passes how it spells a name
(`snake`). On Laravel `relations.ts` (migration, models, forms) and `wire-shape.ts` (what the Strapi
API style's runtimes read) take them from it, where each had worked them out for itself.

- **A type to itself.** The target's side is `inv_source_id` and its place `inv_source_ord`, as a
  component's relation to the type holding it has been since Phase 46's link tables: an order column
  is named for the side whose place it keeps, beside that side's key, which is what
  `StrapiLinkPivot` reads. (Strapi swaps the two order columns' names; nothing here reads its own.)
  No such relation ever migrated, so there was no name to keep: the table is
  `<type>_<type>_<field>_lnk`, of the field alone, so what is declared beside it, and in which
  order, changes nothing of it. For the same reason its migration takes no number among the others
  (`0001_01_03_000002`), which would have moved the ones after it. A field renamed is another field:
  `migrate` leaves the old table, `camis:schema-sync` drops it and says so, as a renamed column.
- **Several between two types** share the types' plain table, as they always have, and the gap
  `sharedLinks` says so. A table for each was tried and taken back: the one that keeps the plain
  table would be told by the document's order, so adding, moving or removing a relation would hand
  its links to another, and what an earlier build used is not known where a project is generated
  afresh for each deployment.
- **Names that meet.** `relationTable` is an error where two relations' names spell one table, or a
  type or a component has it.
- **Strapi's storage layout.** `linkColumns` follows Strapi's `createJoinTable`: `inv_` on the
  target's side, an order column only where the inverse is a list, and on a many-to-many it is that
  column which has the prefix. The cross-check boots Strapi with a type linked to itself three ways
  and reads the rows it wrote by those names.
- **Strapi's archives.** Strapi exports a link from a type to itself as `relation.circular`, the
  kind it also gives the links between an entry's locales, which the documentId gives here. The
  import left out the kind; it leaves out the field `localizations`.
- **Express.** The tables and keys are Laravel's, without order columns, which Express never kept.
  Drizzle names a key by its table, column and target, which for a table named by its relation can
  pass MySQL's 64 characters: such a key is named in the table's configuration, on MySQL and
  PostgreSQL. A plain table's keys keep Drizzle's name, which existing databases have.
- **One-to-many keys (#110).** `relation-keys.ts` (`adapter-kernel`) reports a key with no place.
  One a second relation holds is an error; the way out it names is a many-to-one with an inverse,
  which Strapi boots too (a one-to-many with one it does not, #108), or, where the other relation is
  this one's other side, to declare it there alone. One on a built-in type's table, which the app
  brings itself, is a downgrade that names the column and the project's own migration for it: a
  project may have made it already, so it is not stopped. Where the table has that column already
  (`userColumnsOf`: on the Strapi API style a type `Document`'s key is the users' `document_id`) it
  is an error. Express makes the users' table itself, so there only the first is reported.
- **`camis:schema-sync` drops in the database's own order.** It went by the order of the
  `migrations` rows, which a type put before another changes: the renumbered migration is recorded
  anew, after that of a table naming the type's. `referringFirst` reads the foreign keys instead
  and, of tables that name each other, drops those to one first. PostgreSQL drops a column's indexes
  with it, a unique constraint's among them, which it does not let go by itself.
- **Checks that read a pipe.** `grep -q` stops at its first match, and under `pipefail` the command
  writing to it then fails or not by timing. The two checks that did so read a file, and
  `shell-pipes.test.ts` refuses the pattern in every workflow and script.

**Tests.** `self-relations.test.ts` on what is generated, both API styles; the `self-relations` job
on each database: the models, the admin's forms and the rollback round trip on both styles, and on
Strapi's REST, GraphQL and MCP, link order from both sides, publishing within a locale, a condition
through the relation, a component's relation to its holder's type, an exported archive and one
Strapi 5.67 exported (`self-relations-archive.ts` makes it); then one project whose relations are
added, moved, removed and renamed with rows in place (`self-relations-steps.sh`), over `migrate` and
over `camis:schema-sync`, which then also gets types put before the others and takes them all away.
On Express, `self-relations.test.ts` there and the boot job's link smoke, which typechecks and
pushes the schema and reads links written through it from both sides.

## Phase 124 — a captcha on sign-up (`adapter-filament`)

What Sitlab's strapi-php backend asked of a sign-up with a middleware of its own, in the generated
app: the same variable (`TURNSTILE_SECRET_KEY`), header (`X-Captcha-Token`) and answers, so its web
app moves over unchanged. Strapi has no captcha, so nothing is asked unless the secret is set.

- **Where.** `CamisCaptcha` checks the token; `CamisSignUpCaptcha` calls it as the registration
  route's last middleware, on both storage layouts, so a throttled request costs Cloudflare no call.
  GraphQL's `register` runs no route of its own and calls it beside the same throttle. An account made
  by a sign-in provider or by `POST /api/users` is not a guest's sign-up, and is asked for none.
- **What cannot be checked is refused**, as a bad token is, and logged, with neither the secret nor
  the token. A token Cloudflare calls invalid or spent is the visitor's to put right and is not logged.
- **CORS** allows the header once the secret is set, whatever `CAMIS_CORS_HEADERS` lists: without it
  no browser would send a sign-up from another origin.
- **The Strapi target** is left as it is: a Strapi project adds a middleware in `config/middlewares`.

**Tests.** `sign-up-captcha.test.ts` on what is generated. `SignUpCaptchaTest.php` and
`StorageSignUpCaptchaTest.php` fake Cloudflare: off, accepted, missing, refused, a wrong secret, an
error page, no connection. `SignUpCaptchaLiveTest.php` asks Cloudflare itself with its published test
keys, in the `strapi-api` job.

## Phase 125 — a panel embedded in an existing Laravel app (`adapter-kernel`, `adapter-filament`, `cli`)

Driver: 24 Hour Classroom rebuilds its Inertia admin as a camis panel inside its own Laravel API
app, at `/panel`, beside the old admin, which stays as the measure of what camis still lacks (plan:
features F1 embed and F2 host roles of eight). Until now the Filament target wrote a whole app:
models, migrations, `routes/api.php`, `config/auth.php`, `.htaccess`, an `admin_users` sign-in and
Spatie roles, each of which an existing app already has and relies on.

- **F1, embed.** A Filament target's `embed` (`GenerateOptions.embed`) keeps, of what the app
  generator writes, only the resources, the policies and `Ring1`, and adds a panel provider whose
  pages run on the host's `web` group (its session, cookies and CSRF check) and then Filament's
  `Authenticate` and the host's middleware aliases. Content types bind to the host's models by
  Laravel's names. `materialize` takes `claimExisting: false`, which `camis build` passes for an
  embed: a path the host holds that no earlier build wrote is refused, nothing written.
- **F2, the host's roles.** A policy's `RoleSource` is `spatie`, `strapi` or `host`: on `host` a
  grant is role membership (as on the Strapi layout), read through `PanelRole::of($user)` from the
  user's `roleAttribute`, a backed enum read as its value. `PanelAccess` (the host's `User` uses
  it and implements `FilamentUser`) opens the panel to the roles marked `admin`. No seeder.
- **Gaps.** Errors where the runtime lives in files the host owns: components, dynamic zones,
  json, blocks, custom editors (`embedField`), `onDelete` (`embedOnDelete`), a relation picked on
  its keyless side (`embedInverseRelation`), the Strapi API style or storage (`embedApiStyle`),
  no admin role (`embedAdminRole`). Downgrades for what only an app of camis's own runs: hooks,
  schedules, AI fields, the public role, endpoints and route hooks. The Laravel API style's API
  gaps are not reported: an embed serves no API.

Exit: `embed.test.ts` goldens (file listing, provider, PanelRole, PanelAccess, a conditioned
policy) and its gap tests; `materialize` refuses a held path and writes nothing; `camis build`
with an embed refuses a held policy, then writes the panel and prints the wiring notices.

Next (24 Hour Classroom plan): F3 admin actions, F4 list shaping, F5 pages and widgets, F6 host
enums (a condition over an enum-cast column reads a `BackedEnum`, which Ring 1 does not compare
with a string yet), F7 field help, F8 an embed test kit.

## Phase 126 — help text and host enumerations (`ir-schema`, `adapter-filament`)

Driver: 24 Hour Classroom's site settings show the server's default file cap under a blank field,
and its role picker must never offer `admin` (plan features F6 and F7).

- **F7, help.** A field's `help` is a sentence or `{ hint: Name }`. Filament writes
  `->helperText(...)`; a hint is `app/Filament/CamisPanel/Hints/<Name>.php`, seeded once behind the
  generated `Contracts\Hint`, called each time the form opens.
- **F6, host enumerations.** An enumeration's `source: { enum, allowedBy? }` names
  `App\Enums\<enum>`. Embedded, the form's options come from `PanelEnum::options()` (each case by
  its `label()`, else its headline; only the values `allowedBy` returns), so Filament's own `in`
  rule refuses any other value on save; the list shows the label; a host-mode policy reads the column
  through `PanelValue::of()`, so a condition compares `'public'`, not a case. An app of camis's own
  has no host enumerations: it offers the IR's `values` and reports a `hostEnum` downgrade.

Exit: `panel-fields.test.ts` (goldens: a host-enum form, `PanelEnum`, a hint stub) and the IR's
`panel-fields.test.ts`.

## Phase 127 — admin actions (`ir-schema`, `adapter-filament`, `adapter-kernel`)

Driver: 24 Hour Classroom's admin is mostly buttons with rules: Unpublish, Approve, Deactivate,
Delete account after typing the email; never on yourself or another admin (plan feature F3).

- **IR.** `contentType.actions[]`: `name`, `label`, `handler` (a class name, unique in the
  document), `bulk`, `requires` (a grant, default `update`), `confirm`, `confirmWith` (a field of
  the type), `allowWhen` (Ring 1; only `record.*` and `user.*`), `input` (plain fields), `color`.
- **Filament.** A `Filament\Actions\Action` per action on the list's rows (`BulkAction` too with
  `bulk`, `authorizeIndividualRecords`), its inputs as form fields (host enumerations as in Phase
  126) and a typed confirmation `in` the record's own value. The policy gets `<name>Action`, the
  `requires` record method's roles and conditions each ANDed with `allowWhen` (`record.id` is the
  model's key). `PanelActions::run` asks that ability again before the seeded handler
  (`Contracts\AdminAction::handle(Model, array, Authenticatable): ?string`); `ActionRefused`
  shows why nothing was done. A project without roles runs actions unguarded. The Strapi-style
  Content Manager list keeps Strapi's own actions.
- **Other targets.** `adminFeatureGaps` (kernel): Strapi and Express report help, host enumerations
  and actions as downgrades.

Exit: `admin-actions.test.ts` (IR and adapter; goldens for a list with actions, the policy,
`PanelActions`, a handler stub), `admin-features.test.ts`.

## Phase 128 — admin list shaping (`ir-schema`, `adapter-filament`)

Driver: 24 Hour Classroom's admin lists public tests with their author and question count, newest
first, and comments by a status that is partly "deleted" (plan feature F4).

- **IR.** `contentType.list`: `columns[]` (`path`: a field, a column the host keeps, or
  `relation.field`, one hop at most; or `count: relation`), `sort { by, direction }`, `scope`
  (Ring 1), `filters[]` (`{ field }` an enumeration or boolean, `{ kind: "trashed" }` on a
  softDelete type, `{ query: Hook, options? }`), `perPage`, `readOnly`.
- **Filament.** Columns as `TextColumn`s (a field keeps its own column code, host enumeration labels
  included; `counts()` for a count). The scope goes through `toRecordFilter` to `where`/`orWhere`
  in `getEloquentQuery`, which also bounds the record routes; anything else is a `listScope` error.
  A query filter is `app/Filament/CamisPanel/Filters/<Hook>.php`, seeded behind
  `Contracts\ListFilter::apply(Builder, mixed): Builder` (true for a switch, the chosen value
  otherwise). `perPage` sets the default page size. `readOnly` drops the create and edit pages.
  Embedded, the relations are the host model's; in an app of camis's own an undeclared relation is
  a `listPath` error.

Exit: `admin-lists.test.ts` (IR and adapter; goldens for the shaped table and resource, a filter
stub).

## Phase 129 — admin pages, detail views and widgets (`ir-schema`, `adapter-filament`)

Driver: 24 Hour Classroom's user detail page (counts, follows and connections each removable, ten
actions), its dashboard numbers, analytics report and seeded-courses launcher (plan feature F5).

- **IR.** `contentType.detail { fields[], relations[{ relation, target, label, columns }] }`;
  `list.hidden`; document `pages[{ name, title, icon, poll, widgets, actions }]` (a page action is
  an admin action on no entry: `name`, `label`, `handler`, `confirm`, `input`, `color`) and
  `widgets[{ name, kind: stats|table, title, poll, columns, dashboard }]`.
- **Filament.** A detail view is `Pages/View<Type>` (`ViewRecord`, the type's actions as header
  actions), the resource's `infolist()` of `TextEntry`s and `getRelations()`; each relation is a
  `RelationManager` with the target type's columns and actions. A page is `app/Filament/Pages/<Name>`
  over a seeded view `resources/views/filament/pages/<kebab>.blade.php` and a seeded
  `CamisPanel/Pages/<Name>Data` (`Contracts\PageData::data(array $query): array`, the opening
  query kept for each poll); page actions run through `PanelActions::runOnPage`, which asks the
  page's access again. Widgets extend `StatsOverviewWidget` or `TableWidget` (`records()`), fed by
  seeded `CamisPanel/Widgets/<Name>Data` (`StatsData`, `RowsData`); `$isDiscovered` puts them on
  the dashboard.
- **Embedded.** Pages and widgets are open only to the admin roles (`PanelRole`). The provider
  discovers pages and widgets, serves Filament's dashboard, and marks the host middleware
  persistent, so an account deactivated while a page is open can do nothing more. The app's own
  built-in pages are not written.
- **Other targets.** `adminFeatureGaps` adds `adminList` and `adminPages` downgrades.

Exit: `admin-pages.test.ts` (IR and adapter; goldens for a view page, a relation manager, a page,
a stats widget).

## Phase 130 — the embedded panel's test kit (`adapter-filament`)

Driver: the panel writes over tables and models camis does not own, and its refusals are the
security half of the 24 Hour Classroom parity (plan feature F8, with the `camis check --database`
of F1 as a test the app runs instead: the app's database is there, Node's is not).

- `tests/CamisPanel.php`, seeded: `camisPanelUser($role)`, `camisPanelRefusedAdmins()` (closures
  making admins the host's middleware turns away), `camisPanelRecord($model)`.
- `PanelAccessTest.php`: guest redirected; `/panel`, every resource index and every page `OK` for
  each admin role, `403` for each other role (not `public`), and 302/403 for each refused admin.
- `PanelActionsTest.php`: each action against each non-admin role holding none of the grant it
  `requires` on its type: `Gate::allows` is false.
- `PanelSchemaTest.php`: each type's table holds its fields' columns (an owning relation's `_id`);
  each model has the relations its fields, list and detail view read.

Exit: `embed-tests.test.ts` goldens; the kit passes inside 24 Hour Classroom's API.

Found by the site's settings screen, built on the kit:

- A field's `requiredWhen: {on}` names a boolean field of its own type (`required_when_field`
  otherwise); the admin form requires the field while that switch is on (`requiredIfAccepted`).
  Strapi and Express report `adminRequiredWhen` downgrades.
- An integer or float field's `min`/`max` reach the admin form (`minValue`/`maxValue`, and
  `integer()` for an integer): Filament's forms checked neither before.
- A trimmed text in an embedded panel is stored through `TrimmedText::of` when the form saves (the
  host's model has no camis cast), so a blank one is null there too.
- An embedded panel fetches nothing from a third party: no Bunny web font (Inter where the device
  has it) and no ui-avatars picture (`PanelAvatars` draws initials as a data URI), since both would
  send an admin's address, and the avatar their name, to an outside service.
- A page gathers its data again once one of its actions has run, rather than at the next poll.
- A delete action (`requires: delete`) on a detail view returns to the list once it succeeds,
  rather than redrawing the entry it removed.
- A typed confirmation is trimmed before it is compared, and its error says it is not the entry's
  value rather than Laravel's "the selected … is invalid".
- A field's `label` is the words the admin names it by, on its form and in its errors (Strapi and
  Express report `adminLabel` downgrades).
- An embedded panel's single type opens its one entry from its list, as the Strapi-like admin's
  does, so a host's settings row is one form; the kit's admin test follows a list's redirect when
  it stays within the list's resource.

## Phase 138 — a sign-up fires Laravel's `Registered` (`adapter-filament`)

Driver: 24 Hour Classroom sends its own verification mail when an account is made (Laravel's
`MustVerifyEmail`, whose listener answers `Registered`), and lets the account sign in before it is
verified, which Strapi's email confirmation would not. The Strapi API style's sign-ups made the
account without a word to the app.

- `POST /api/auth/local/register` and a provider's first sign-in fire
  `Illuminate\Auth\Events\Registered` once the account is made and given its role. A register to
  an address already taken makes no account and fires nothing. A camis user model does not
  implement `MustVerifyEmail`, so Laravel's own listener sends nothing unless the app's model does.

Exit: `AccountExistenceTest` (one event for a sign-up, none for a taken address); the
`AuthController` and `StrapiProviders` goldens.

## Phase 137 — an unknown API path is a 404 for every method (`adapter-filament`)

Driver: 24 Hour Classroom's API answers `DELETE /api/materials/1/shares/abc` (no route: the share id
is numeric) with 404, as Strapi answers any path it has no route for. The Strapi API style's
fallback was Laravel's `Route::fallback`, which matches GET only, so any other method got a 405
naming the supported ones.

- The fallback inside the Strapi group is `Route::any(...)->fallback()`: every method gets the 404
  in Strapi's error body.

Exit: `EndpointsTest` (five methods on a path with no route), `single-types.test.ts` and the routes
goldens.

## Phase 135 — register's allowed fields are stored (`adapter-filament`)

Driver: 24 Hour Classroom's sign-up sends the person's display name beside a username, as
`register.allowedFields` lets a Strapi app do. The Laravel app took an allowed key and dropped it:
`StrapiUsers::add` wrote only the keys it names (and `name` was always the username).

- `StrapiUsers::add($values, $more)`: each of `$more`, the allowed keys beyond username, email and
  password, is stored where `users` has the column; the app's own `name`, when allowed and given,
  replaces the username there. A key with no column is taken and not stored. Other callers (the
  admin's and `/api/users`' creates, a provider's sign-up) pass none, so nothing else changes.

Exit: `AccountExistenceTest::test_an_allowed_register_field_is_stored_on_the_account`.

## Phase 134 — soft delete on the Filament target (`adapter-filament`, `adapter-express`)

Driver: 24 Hour Classroom's API keeps deleted questions and comments (graded answers point at a
question after its test changes; a deleted comment's replies come back with it). The IR has had
`options.softDelete` since Phase 1, but only the Strapi target reported it: the Filament and Express
targets dropped it without a word, against "a target that can't represent a feature reports a gap".

- **Filament, Laravel storage (both API styles).** A soft-delete type's migration adds
  `$table->softDeletes()` (`precision: 3` on the Strapi API style, which keeps milliseconds) and its
  model uses Eloquent's `SoftDeletes`, so every read, the APIs' and the admin's, leaves a deleted
  row out, and every delete, which already goes through the model, stamps `deleted_at`.
- **onDelete.** A soft delete keeps the row, so the links to it still hold: a relation's `cascade`
  or `restrict` into a soft-deleting type acts only when the entry is deleted for good
  (`forceDelete`), not on the soft delete.
- **Gaps.** Strapi's own storage layout: a downgrade (the Strapi app deletes the row). A type that
  keeps a document in several rows (draft and published, or one per locale): an error, since one
  row cannot be deleted while another is kept. Express: a downgrade.

Exit: `soft-delete.test.ts` in adapter-filament (both API styles, the storage downgrade, the two
errors) and adapter-express (the downgrade); `OnDeleteTest` (the on-delete fixture's soft-deleting
shelf keeps its books until it is deleted for good).

## Phase 136 — a relation that reads deleted entries (`ir-schema`, `ir-core`, `adapter-filament`)

Driver: 24 Hour Classroom's graded answers keep the question they answered after the teacher takes
it out of the test (a soft delete), and a deleted comment's replies still name it. With Phase 134's
soft delete, the generated relation hid those rows, and a hand-written model trait cannot put them
back: the generated model's own method wins over a trait's.

- **IR.** A relation field's `includeDeleted: true` (a content type's own manyToOne or oneToOne, to a
  type with `softDelete`); anything else is `invalid_include_deleted`.
- **Filament, Laravel storage.** The relation's `belongsTo` adds `->withTrashed()`. On Strapi's own
  storage the target keeps no deleted rows (Phase 134's downgrade), so there is nothing to read.

Exit: `fields.test.ts` (the flag), `invariants.test.ts` (both refusals), `soft-delete.test.ts` (the
generated relation, beside one without the flag).

## Phase 133 — endpoint validation by field, and throttles per account (`ir-schema`, `adapter-kernel`, `adapter-filament`, `adapter-strapi`)

Two things 24 Hour Classroom's web app needs from its hand-written endpoints once it runs on camis:
its forms show each field's error, and a school's pupils share one address, so a signed-in user's
budget must be their own.

- **Validation by field.** A Laravel `ValidationException` thrown in an IR endpoint's handler (or
  its middleware) answers Strapi's shape with `details.errors`: one entry per failed rule, its
  `path` split at dots, its `message` and `name: "ValidationError"`; the error's `message` stays the
  first one, as before. Elsewhere in the API nothing changes.
- **`throttle.per: "account"`** on an endpoint counts each signed-in account on its own, keyed
  `account:<id>` under the same HMAC as an address; a caller without an account (any caller of a
  public endpoint) counts by its address, as `per: "address"`, the default, does. DEPLOY.md's table
  and the contract say so. The Strapi target's guard runs before authentication, so there it counts
  per address: a downgrade gap.

**Tests.** `hooks.test.ts` (the IR), `endpoint-guards.test.ts` on both targets, `endpoints.test.ts`;
`EndpointsTest.php` (field errors; two accounts behind one address; a public caller per address).

## Phase 132 — a sign-up screen (`ir-schema`, `permissions`, `adapter-kernel`, `adapter-filament`, `adapter-strapi`, `adapter-express`)

24 Hour Classroom asks each new account for its role (from a short list) and, for students, a
birth month and year, refusing anyone who may be under 13 without keeping the answer. The Strapi API
style's sign-up only copies `register.allowedFields` onto the user, and a provider's first sign-in
makes the account at once, so neither could ask.

- **IR.** `accounts.signUp: {hook, fields?, roles?}`: the hook's name, the fields it reads (hook
  scalars, never stored) and the roles it may give. Needs the built-in user; a field named
  `username`, `email` or `password`, a field or role named twice, and a hook name another hook,
  policy, middleware, schedule or endpoint has are refused. The permissions bundle refuses a role
  that is undeclared, public or an admin's, and roles without a `defaultRole`.
- **Filament, Strapi API style on Laravel storage.** `App\Hooks\<hook>` (seeded) implements the
  generated contract: `screen(CamisSignUpRequest $signUp): ?string`, throwing `CamisSignUpRefused`
  to refuse. `POST /api/auth/local/register` takes the fields beside its own, checks their types,
  and runs the screen before any account is looked up; a refusal is a 400 ValidationError with the
  hook's message and leaves nothing behind. A provider's first sign-in
  (`GET /api/auth/:provider/callback`) answers 400 `Finish signing up` with
  `details.signUp: {provider, fields}`, keeping the provider's answer in the session; the client
  sends the fields to `POST /api/auth/:provider/sign-up`, which screens and signs up. A refusal there
  also forgets the provider's answer. Accounts an administrator makes are not sign-ups. GraphQL's
  `register` takes no extra field, so the screen sees none. Without a screen nothing changes but
  the finish route, which answers 404.
- **Elsewhere an error gap**: the Laravel API style, Strapi's storage layout, the Strapi target and
  Express, since a sign-up the screen would refuse would otherwise be let through.

**Tests.** `sign-up.test.ts` (IR), `validate.test.ts` (roles), the kernel's gap, the adapter's
`sign-up.test.ts` (files, config, wiring, gaps, `php -l`), and `SignUpScreenTest.php` in the
`strapi-api` job: refusal, role, default role, unstored fields, types, unknown fields, a role the
project may not give, a provider's wait and finish, a refused provider sign-up, no screen.

## Phase 139 — sign-up refusals that name their field (`adapter-filament`)

**Why.** A sign-up screen refuses with one message, always a 400 ValidationError with no details.
A client whose form shows each error beside its field (a birth year refused by an age check) has
nowhere to put it, and one that treats "sign-ups are closed" differently from a field it can fix
cannot tell the two apart without matching the message's words.

**What.** `CamisSignUpRefused($message, field: ?string, forbidden: bool)`. With `field` the 400's
details carry Strapi's validation entry, `errors: [{path: [field], message, name}]`, as the
sign-up's own field checks do; with `forbidden` it is `403 ForbiddenError`. A plain refusal is
unchanged. The seeded hook's interface comment says so.

**Exit criteria.** SignUpScreenTest: a refusal with `field` answers 400 with that path, one with
`forbidden` 403 `ForbiddenError`, and neither makes an account.

## Phase 131 — a project's own traits on generated models (`adapter-kernel`, `adapter-filament`, `cli`)

24 Hour Classroom, rebuilt as a camis app, keeps the rules of its models (query scopes, helpers, its
PHP enums as casts) in hand-written code that the generated models must use. A protected copy of a
model would stop following the IR, so the filament target names traits instead.

- **Where.** `modelTraits` in a filament target of `camis.config.json`: content type → fully
  qualified trait names, used in that order after camis's own traits. The traits live in the
  protected folder; a trait's `initialize<Trait>()` can `mergeCasts()` to cast a column to a PHP enum.
- **Errors, before anything is written:** a content type the IR lacks, the built-in user (its model
  is the app's own), a name that is no PHP class name, two traits of one short name, and a trait whose
  short name one of camis's own traits on that model has (`HasDocumentId`, `HasMedia`, …).
- **Not on other targets:** the config refuses `modelTraits` on a strapi or express target.

**Tests.** `model-traits.test.ts` (imports, order, unchanged models, each error), the CLI's
`config.test.ts` and `generate.test.ts` (passed through, refused elsewhere).

## Phase 140 — a provider sign-in that finds the password account (`adapter-filament`)

**Why.** Strapi keeps one account per provider: someone who registered with a password and later
presses "Continue with Google" is told the address is taken. An app moving onto camis whose old
sign-in linked the two by address (24 Hour Classroom) would lock those people out of Google.

**What.** `config('camis.users_permissions.link_by_email')`, from `CAMIS_LINK_BY_EMAIL`, lists
providers trusted with addresses. Such a provider's sign-in with no account of its own for the
address signs in the `local` account of that address (compared as every other sign-in compares
them) and confirms it, since the provider has just proven the address; the account stays `local`,
so its password goes on working. Empty by default, which is Strapi's behaviour.

**Exit criteria.** ProvidersTest: without the setting a Google sign-in for a password account's
address is `Email is already taken.`; with `google` listed it signs that account in and confirms
it, one account remains, and an unlisted provider still links nothing.

## Phase 141 — widgets about an entry, and charts (`ir-schema`, `adapter-filament`)

**Why.** An admin's page about one account shows its counts and the notifications it was sent, and
an analytics page draws its daily numbers as a chart. Phase 129's widgets were the dashboard's and
pages' alone, and drew numbers and rows only.

**What.** A widget with `record: true` is about one entry: a detail view names it in
`detail.widgets`, it shows above the entry's values, and its seeded hook is given the entry
(`RecordStatsData::stats(Model $record)`, `RecordRowsData::rows(Model $record)`). Such a widget
shows nowhere else. A widget of `kind: "chart"` names its `chart` (`line` or `bar`) and draws the
`labels` and `datasets` its `ChartData` hook returns; its optional `filters` (value and label) are
offered above it, the first picked to start, and the one picked is passed to the hook. Filament
draws charts with the Chart.js it ships, so nothing is fetched from a third party. Strapi and
Express report them under the admin pages gap they already report.

**Exit criteria.** The IR refuses a detail widget that is undeclared or not about an entry, an
entry's widget on a page or the dashboard, a chart with no chart kind and a chart about an entry.
The Filament target puts a detail view's widgets in its header, hands each its record, and writes a
ChartWidget with its type, filters and hook; goldens for both.

## Phase 142 — choices and limits on admin actions (`ir-schema`, `adapter-filament`)

**Why.** An admin seeding a course or giving one a site address picked it from a list in the old
admin, and typed a key or an id in the panel; the old admin also let an admin resend a verification
mail at most six times a minute, and the panel let them resend without end.

**What.** An action's (or a page action's) `choices` name, per input, a seeded `Choices` hook
(`options(): array`, value => label): that input becomes a searchable select of those options, and
Filament refuses a value that is not one of them. Choices hold text or a whole number. Its `limit`
(`max` runs in `perMinutes` minutes) is counted per action and signed-in user by `PanelActions`, on
the server, before the handler runs: once over, the run is refused with how long to wait.

**Exit criteria.** The IR refuses choices for no input or for an input that is not text or a whole
number, and a limit of no runs. The Filament target writes the select over its seeded hook, the
`Choices` contract once, and passes the limit to `PanelActions`, whose `RateLimiter` check refuses
the run past it; goldens for both.

## Phase 143 — the panel's admin shaping in the Content Manager (`adapter-filament`)

**Why.** 24 Hour Classroom's API rebuilt on camis is an app of camis's own in the Strapi API style,
so its admin is the Content Manager. Phases 127–129 and 141 left that admin as Strapi's: a type's
actions, detail view, project filters, scope and hidden list were not applied there, and nothing
said so; the detail view's page was even written without a route. A list may also not count a
relation another type declares the inverse of, although the model has it.

**What.** A Content Manager list offers the type's actions on its rows after Strapi's Duplicate
(bulk ones in its bulk group), a "View" on each row where the type has a detail view, and its
`query` and `trashed` filters after its attribute constraints. A detail view is routed as in
any other panel, its relations' lists on it and on the edit page. The list's `scope` and `hidden`
apply. What the Content Manager leaves to its view configuration (columns, sort, page size,
`readOnly`) is a `contentManagerList` downgrade. A list may read an inverse relation.

**Exit criteria.** `content-manager-admin.test.ts`: goldens for the table and the view page, the
filter, the hidden list, the gap, no `listPath` gap for an inverse.

## Phase 144 — the admin shaping of the Users list (`adapter-filament`)

**Why.** The same app's admin works on people: their role and when they were deactivated, columns
of its own on `users`; Deactivate, Verify, Change role; a person's page with their tests and
follows. The users-permissions Users list was fixed (username, email, confirmed, blocked) and took
none of the builtin user's `list`, `actions` or `detail`.

**What.** Where the builtin user has a `list`, the Users list is that list (columns, filters, order,
page size, scope), its rows offer the type's actions (and "View" where it has a detail view), and
its detail view is routed with its widgets and related lists, as in an embedded panel. Its paths
may name the builtin user's fields the users do not hold: those stay out of the users' schema and
API (the `builtinUserField` downgrade) and are read as the app's own columns, which a migration of
its own adds, as Phase 128 reads a column the host keeps. Its relations are the app model's.
Without a `list`, the Users list is Strapi's as before.

**Exit criteria.** `content-manager-admin.test.ts`: the Users resource golden, the action's policy
method reading the app's own column, the detail view, the field kept out of the serializer.

## Phase 145 — a condition over a model's enumeration case (`expr-php-emit`)

**Why.** The API rebuilt on camis gives its models the old app's casts through model traits, so a
policy reads `$record->visibility` as a `Visibility` case, and Ring 1's `eq` handed the case to
`strcmp`: every admin action whose condition compared an enumeration threw. An embedded panel
read such values through `PanelValue`; an app of camis's own never did.

**What.** The PHP runtime's `var` reads a backed enumeration's case as its value and a pure one's
as its name, as the TS evaluator reads the same row as JSON. No vector changes.

**Exit criteria.** `runtime.php.test.ts`; the PHP conformance run; the Ring1 golden.

## Phase 146 — a fleet: the manifest, the health report, status and doctor (`fleet`, `cli`, `adapter-filament`, `strapi-plugin-camis`)

**Why.** A project may be deployed more than once (a shared host on PHP, a home server, a VPC),
some instances sharing a database and some not, and nothing said which instances exist, which one
should serve, or whether they agree. This is the first of the fleet phases
([docs/FLEET.md](./FLEET.md)): routing follows in Phase 147; database sync between groups, the
write lease and the in-code router are later phases.

**What.** A new package, `@camis/fleet`, reads `fleet.json` (instances in priority order, each in
a database group) with located problems, and fixes the health report's wire format (version 1,
`packages/fleet/fixtures/health`). Every runtime answers it at `/api/_fleet/health` once
`FLEET_INSTANCE` and `FLEET_GROUP` are set: a camis app through static PHP on both storage layouts
(`FleetHealth`, `config/camis-fleet.php`), Strapi through strapi-plugin-camis. Anyone gets the
short report (503 and `degraded` when the database is out of reach); the fleet token adds the
version, the database, a hash of the content model and a keyed fingerprint of each secret.
`camis fleet status` asks every instance; `camis fleet doctor` compares secrets, content model,
database, versions and clocks.

**Exit criteria.** `packages/fleet` (manifest, health report, status, doctor); `fleet.test.ts` in
the CLI; `fleet-health.test.ts` and the three route goldens in the Filament adapter;
`FleetHealthTest.php` in the boot job on sqlite, mysql and pgsql; `fleet-health.test.ts` in the
plugin, which reads the same fixtures.

## Phase 147 — the fleet's router: a Cloudflare Worker generated from the manifest (`fleet`, `cli`)

**Why.** Steve's choice of router (2026-12-17): Cloudflare first. Something outside every instance
has to send each request to the first healthy one, and shared hosting can run no proxy.

**What.** The routing rule is pure (`route-plan.ts`, `route-request.ts`): a read tries the
instances in priority order, fast before slow and a standby last; three failures in a row take an
instance out for thirty seconds; an instance whose usual time to first byte passes its `slowMs`
goes behind the others until it is well under; a timeout or a 502, 503 or 504 moves a read on, and
any other answer is the instance's own. A write goes to the write group only (the first
instance's) and is sent once. `camis fleet router` bundles the rule with the manifest into a
Worker (`worker.js`, `wrangler.jsonc`): what it knows of the fleet lives in one Durable Object, a
cron trigger probes every instance's health report, and `/_fleet/router` shows the state to the
fleet token. Until the write lease exists, writes stop while the whole write group is out.

**Exit criteria.** `route-plan.test.ts`, `route-request.test.ts`; `emit-router.test.ts` runs the
emitted Worker in Miniflare (failover, probes, the status page) and holds `wrangler.jsonc` golden.

## Sequencing rationale (quick reference)

1. **Strapi first** — mature schema validates the IR fastest, with the thinnest adapter.
2. **Import + round-trip early** — locks the IR's neutrality before targets multiply.
3. **Ring 1 before second target** — the cross-language contract must exist before the PHP
   adapter needs it.
4. **Filament second** — highest value, hardest path; do it once Ring 1 is trustworthy.
5. **Ring 2, Express, AI, CLI** — breadth and polish, each resting on a proven core.

## Definition of done (per package)

- Tests written first; red→green→refactor visible in history.
- Public API documented; no `any` leaks across package boundaries.
- One responsibility; no sibling-adapter imports.
- Golden/conformance tests where codegen or cross-language behavior is involved.
