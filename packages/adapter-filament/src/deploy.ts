import {
  endpointGuardsTable,
  isGuardedEndpoint,
  type GeneratedFile,
  type StorageLayout,
} from "@camis/adapter-kernel";
import type { Endpoint } from "@camis/ir-schema";

/**
 * The paragraphs that differ per storage layout: what the overlay contains, who owns the database
 * it points at, and what the first deploy actually runs. On the Strapi layout camis emits no
 * migrations and no seeder at all — Strapi's own boot creates and alters every table — so the
 * guide has to say where the schema comes from and how to check it. The one migration to run there
 * is the Laravel skeleton's own, of the cache tables.
 */
const intro = (layout: StorageLayout): string =>
  layout === "strapi"
    ? `This directory is a standard Laravel 12 application with a camis-generated overlay
(models, JSON API controllers, policies) that reads and writes a **Strapi 5** database
directly. No migrations and no Filament admin panel are generated: Strapi owns the schema,
and Strapi's own admin panel owns content editing.`
    : `This directory is a standard Laravel 12 application with a camis-generated overlay
(models, migrations, Filament resources, policies). Deployment is stock Laravel.`;

const databaseIntro = (layout: StorageLayout): string =>
  layout === "strapi"
    ? `Point the connection at the same database the Strapi instance uses; no code changes between
environments.

Strapi owns the schema: boot Strapi against this database before the first deploy and after
each schema change; run \`php artisan camis:strapi-schema-check\` to verify every table and
column this app reads or writes is present.`
    : `Set the connection in \`.env\`; no code changes between environments.`;

const firstDeploy = (layout: StorageLayout): string =>
  layout === "strapi"
    ? `The generated JSON API in \`routes/api.php\` needs Laravel to route it: this layout has
\`camis scaffold filament --storage strapi\` add \`api: __DIR__.'/../routes/api.php'\` to
\`bootstrap/app.php\` rather than run Laravel's API installer, which would also install Sanctum
this layout does not use. Add that line by hand on an existing app. Custom endpoints belong in
\`routes/api-custom.php\` (never overwritten).

With the Strapi API style, \`camis scaffold filament\` also prepends the generated
\`StrapiErrors\` middleware to the \`api\` group in \`bootstrap/app.php\`; on an existing app add
\`$middleware->prependToGroup('api', \\App\\Http\\Middleware\\StrapiErrors::class);\` inside
\`->withMiddleware(...)\` by hand, with
\`$middleware->prependToPriorityList(\\Illuminate\\Routing\\Middleware\\ThrottleRequests::class, \\App\\Http\\Middleware\\StrapiJsonBody::class);\`
so a credential body refused as not JSON takes no throttle turn. \`routes/api.php\` prepends
\`StrapiErrors\` too, but \`route:cache\` stops
Laravel reading route files, so without the bootstrap line a cached app loses Strapi's error
envelope.

Sessions are the JWT Strapi's users-permissions plugin issues, so \`JWT_SECRET\` must hold the
same HS256 secret as the Strapi instance — a session minted by either app is then accepted by
both. As on Strapi, a change of an account's password or address ends its sessions: the token carries
the account's stamp from the Strapi project's \`camis_account_stamps\` table, a change made through
this app's \`User\` model renews it, and a token of another stamp is refused. An account is
registered only with an address that every mailer sends as it stands and every database compares
alike, as on Strapi: printable ASCII, no quoted local part or address literal. The secret must be
**at least 32 bytes**: firebase/php-jwt rejects a shorter HMAC key, and because
that failure looks exactly like a bad token, every authenticated request would answer 401 with no
other clue. Strapi imposes no such minimum, so a secret that works there can still be too short
here. \`CAMIS_EMAIL_CONFIRMATION\` mirrors Strapi's "Enable email confirmation" advanced
setting, and \`CAMIS_AUTH_THROTTLE_PER_MINUTE\` (default 10, floored at 1) sets the request rate
allowed on \`/auth/local\` and \`/auth/local/register\` — each route in a bucket of its own per
client address. \`CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR\` (off unless set) bounds the sign-ins to one
name as well, from any address, counted apart from the Strapi instance's. The throttle is read through the generated \`config/camis.php\`; after changing
it re-run \`php artisan config:cache\`, and \`php artisan route:cache\` too if routes are cached —
the rate is baked into the cached route definition.

The throttles, and the lock of a write that may create its entry, are kept in Laravel's cache. Its
default \`CACHE_STORE\`, \`database\`, needs the tables \`cache\` and \`cache_locks\`, which neither
Strapi nor \`camis scaffold\` makes: without them every sign-in answers 503. Once \`.env\` names
Strapi's database, the \`migrate\` below adds the two and Laravel's own \`migrations\`, and nothing
else; run again, it does nothing. Strapi leaves the three alone (its own are \`strapi_migrations\` and
\`strapi_migrations_internal\`). Leave the line out with \`CACHE_STORE\` \`redis\` or \`memcached\`, as
you must where a content type is stored in a table of one of those three names: the \`migrate\` then
fails, and changes no table of Strapi's. A plain \`php artisan migrate\` would add Laravel's \`users\`,
\`sessions\` and \`jobs\` tables too. The API needs none, but a page of your own (Laravel's \`/\` too)
needs \`SESSION_DRIVER=file\` without them.

\`\`\`sh
composer install --no-dev --optimize-autoloader
php artisan key:generate
# Strapi created the schema; verify this app's view of it before serving traffic:
php artisan camis:strapi-schema-check
# only with CACHE_STORE=database (Laravel's default):
php artisan migrate --force --path=database/migrations/0001_01_01_000001_create_cache_table.php
php artisan config:cache
php artisan route:cache
\`\`\`

These steps run no migration of the project's own. Run each one in \`database/migrations\` that you
wrote by itself, oldest first; \`camis upgrade\` runs none of them either, and names them:

\`\`\`sh
php artisan migrate --force --path=database/migrations/<file>
\`\`\``
    : `The generated JSON API in \`routes/api.php\` requires Laravel's API layer
(\`php artisan install:api\`) — \`camis scaffold filament\` runs it for you; add it manually on
an existing app. Custom endpoints belong in \`routes/api-custom.php\` (never overwritten).

A deployment may scaffold the app anew each time: the migrations Sanctum and Spatie publish have the
same names in every scaffold (\`0001_01_04_000000_create_personal_access_tokens_table\`,
\`0001_01_04_000001_create_permission_tables\`), so \`php artisan migrate\` runs them once. A database an
earlier camis deployed to has them under the time of that build: they are recorded once more under
these names, and the tables and their rows stay. Nothing is to be done by hand.

With the Strapi API style, \`camis scaffold filament\` also prepends the generated
\`StrapiErrors\` middleware to the \`api\` group in \`bootstrap/app.php\`; on an existing app add
\`$middleware->prependToGroup('api', \\App\\Http\\Middleware\\StrapiErrors::class);\` inside
\`->withMiddleware(...)\` by hand, with
\`$middleware->prependToPriorityList(\\Illuminate\\Routing\\Middleware\\ThrottleRequests::class, \\App\\Http\\Middleware\\StrapiJsonBody::class);\`
so a credential body refused as not JSON takes no throttle turn. \`routes/api.php\` prepends
\`StrapiErrors\` too, but \`route:cache\` stops
Laravel reading route files, so without the bootstrap line a cached app loses Strapi's error
envelope.

The Strapi API style adds a NOT NULL unique \`username\` column to \`users\`; run its migration
against an empty users table, or backfill usernames first. Its tokens last as long as Strapi's
settings say, each set on the token itself: \`CAMIS_JWT_LIFESPAN\` seconds (default 2592000, 30
days; 0: no expiry) for the token sign-in returns by default (\`CAMIS_JWT_MANAGEMENT=legacy-support\`), and with \`CAMIS_JWT_MANAGEMENT=refresh\`
\`CAMIS_ACCESS_TOKEN_LIFESPAN\` seconds (default 600) for each access token, renewed through
\`/auth/refresh\` (see Sign-in sessions). Laravel's \`SANCTUM_TOKEN_EXPIRATION\` is not read:
leave \`expiration\` null in \`config/sanctum.php\`, since Sanctum applies it to every token by
age, on top of the token's own expiry, and so would cut those lifetimes short.
\`CAMIS_AUTH_THROTTLE_PER_MINUTE\` (default 10, floored at 1) sets the request rate allowed
on \`/auth/local\` and \`/auth/local/register\` — each in a bucket of its own per client address
(with the Strapi API style, every credential route: see Sign-in sessions). It is read through the
generated \`config/camis.php\`; after changing it re-run \`php artisan config:cache\`. Without the
Strapi API style re-run \`php artisan route:cache\` too if routes are cached —
the rate is baked into the cached route definition; with it, the rates are read per request.

\`\`\`sh
composer install --no-dev --optimize-autoloader
php artisan key:generate
php artisan migrate
# only when roles were configured (database/seeders/RolePermissionSeeder.php exists):
php artisan db:seed --class=RolePermissionSeeder
php artisan filament:optimize
php artisan config:cache
php artisan route:cache
\`\`\``;

/** Who may sign in to the Filament admin (the Strapi storage layout serves Strapi's admin instead). */
const adminSection = `## Admin sign-in

The admin's accounts live in their own \`admin_users\` table, apart from the API's users, as
Strapi keeps them: the generated \`config/auth.php\` gives them the \`admin\` guard, which the
admin panel signs in on, and an API user never reaches the admin. Only an active account holding
a role the roles file marks \`"admin": true\` may sign in, and never a blocked one; a project
without roles lets every active account in. Make the first admin after seeding (the password is
asked for when \`--password\` is left out):

\`\`\`sh
php artisan camis:admin admin@example.com --name="Admin"
\`\`\`

On the Strapi API style, Settings › Admin users manages the rest, and
\`php artisan strapi:import-admins --database=<the Strapi database>\` brings a Strapi project's
admin accounts over with their passwords and admin roles. Bring the roles in first:
\`camis import strapi <project> --admin-roles-from <its .tmp/data.db>\` (or \`camis new
--from-strapi … --admin-roles-from …\`) adds Strapi's admin roles and their permissions to the
roles file, so each account finds its role once the app is rebuilt and seeded.

\`camis scaffold filament\` signs the panel in on that guard. An app scaffolded before admin
accounts were separate still signs its admins in as users: add \`->authGuard('admin')\` after
\`->login()\` in \`app/Providers/Filament/AdminPanelProvider.php\`, make each admin again with
\`camis:admin\`, then delete their old rows from \`users\`, where the API still lists them.

The panel's sign-in checks one password hash whether or not the email names an account, so its
time tells no admin account apart; a stored hash the hasher cannot read fails as a wrong password
rather than a 500, Strapi's \`$2a$\` hashes match, and a matched password of another cost is stored
again at the configured one. The generated \`CamisAuthServiceProvider\` sets that up, and
\`camis scaffold filament\` registers it in \`bootstrap/providers.php\`. On an app scaffolded
before, add this line to that file's array, after the admin panel's provider; until then the panel
signs in as Laravel's own provider does:

\`\`\`php
    ...(class_exists(\\App\\Providers\\CamisAuthServiceProvider::class) ? [\\App\\Providers\\CamisAuthServiceProvider::class] : []),
\`\`\`

\`php artisan make:provider\` and \`php artisan make:filament-panel\` rewrite that file from its
evaluated array, which drops the line until the first build has emitted the provider (and lists it
plainly after one). \`camis build\` warns, with the line to add again, whenever the file no longer
lists the provider.

`;

const offlineStep = (layout: StorageLayout): string =>
  layout === "strapi"
    ? `Run \`php artisan camis:strapi-schema-check\` via your host's one-off
job runner, or locally against the production database.`
    : `Run the migrate/seed steps via your host's one-off job runner, or
locally against the production database.`;

/** strapi::cors as config/cors.php has it, and where it is stricter than Strapi. */
const corsSection = `

## CORS

\`config/cors.php\` is Strapi's \`strapi::cors\` with one deliberate difference: credentials
(cookies) are allowed only for origins listed in \`CAMIS_CORS_ORIGIN\`, never with \`*\`. With the
default \`*\` any origin is answered with \`Access-Control-Allow-Origin: *\` and no credentials,
which is all a client sending its token in the \`Authorization\` header needs. Strapi echoes any
origin with credentials instead, which lets any site read what a visitor's cookies buy.

| Variable | Default | Meaning |
| --- | --- | --- |
| \`CAMIS_CORS_ORIGIN\` | \`*\` | Comma-separated origins (\`https://app.example.com,https://admin.example.com\`); \`*\` is any origin, without credentials |
| \`CAMIS_CORS_CREDENTIALS\` | \`true\` | Allow credentials for the listed origins; never applied with \`*\` |
| \`CAMIS_CORS_HEADERS\` | \`Content-Type,Authorization,Origin,Accept,X-Requested-With,x-strapi-refresh-cookie\` | Request headers allowed; \`*\` allows any |
| \`CAMIS_CORS_EXPOSE\` | \`Retry-After\` | Response headers a browser lets the caller read, so a throttled client knows when to retry |
| \`CAMIS_CORS_METHODS\`, \`CAMIS_CORS_MAX_AGE\` | Strapi's | As in \`strapi::cors\` |

Re-run \`php artisan config:cache\` after changing them.`;

/** The captcha of a sign-up (CamisCaptcha): the Strapi API style, on either storage layout. */
const captchaSection = (graphql: boolean): string => `

## Sign-up captcha

A sign-up (\`POST /api/auth/local/register\`${graphql ? " and GraphQL's `register`" : ""}) can ask for a Cloudflare Turnstile token. It is
off unless \`TURNSTILE_SECRET_KEY\` is set.

- \`TURNSTILE_SECRET_KEY\`: the secret key of the site's Turnstile widget. Re-run
  \`php artisan config:cache\` after changing it. The widget's site key, which is public, belongs in
  the frontend: with the secret set and no widget in the sign-up form, nobody can sign up.
- The frontend sends the token the widget gives it in the header \`X-Captcha-Token\`, not in the
  body. A token is good once and for five minutes, so the form asks the widget for another after
  each refused sign-up. The header needs no place in \`CAMIS_CORS_HEADERS\`: with the secret set
  CORS allows it.

A sign-up without a token answers 400 \`Please complete the captcha.\`, and one whose token
Cloudflare does not accept 400 \`The captcha was not accepted. Please try again.\` So does every
sign-up while Cloudflare cannot be reached or refuses the secret, and the log then says which, so
the server must be able to call \`https://challenges.cloudflare.com\`. The registration throttle
counts first. Signing in, recovering a password, a sign-in provider's accounts and
\`POST /api/users\` ask for no token.

Cloudflare publishes secret keys for testing, which accept or refuse every token of its test
widgets: never set one in production.`;

/** users-permissions' credential routes, its refresh cookie and what an upgrade changes. */
const sessionsSection = `

## Sign-in sessions

A change of an account's password or address (compared without case) ends every session and token
it has, whoever makes it: the account's owner, a reset, an administrator in the panel or the API,
the project's own code saving the \`User\` model. No sign-in, refresh or second change that began
before the change outlives it, whatever isolation level the database defaults to, and the request
that made the change answers with a new session. A request whose session has ended meanwhile neither
edits nor deletes its own account: it answers 401. What the database refuses because two changes of
one account met answers 400 "The account was changed at the same time: try again". A
code mailed before the change is taken back. A hook, or any code of the project's, ends an account's
sessions for another reason with \`\\App\\Support\\StrapiSessions::end($user)\`.

The \`User\` model's events say when: \`saveQuietly()\`, \`User::query()->update()\` and SQL raise
none, so end the sessions beside them. \`CamisAuthServiceProvider\` listens for them, so
\`bootstrap/providers.php\` must list it; the API's and the panel's own changes do not depend on
that. Every token of the account goes, one the project made with \`createToken()\` too.

An account is given only an address that every mailer sends as it stands and every database
compares alike, at registration, through \`/api/users\`, in the admin panel and by a sign-in
provider: printable ASCII, no quoted local part or address literal, and an international domain in
its \`xn--\` form. An account that already has another keeps it and signs in.

Every route that checks a password or a refresh token is throttled, each group of routes in a
bucket of its own so a flood of one never locks out another. A sign-in, recovery mail or
confirmation mail counts per client address and the name it gives, so a guesser at one name, or
everyone else behind the same address, does not lock another account out.
A name counts with its case, width, accents and surrounding spaces folded out, and the turn is
taken before the account is looked up: whether it finds an account has no bearing on the throttle,
so the throttle tells a caller neither that an account exists nor which names are one account. A
guesser who tries many names gets a turn for each, among them
an account's username and email, or two names the database matches (its collation may ignore what
folding keeps), so the per-address ceiling is the bound:
\`CAMIS_AUTH_ADDRESS_THROTTLE_PER_MINUTE\` (default 50, never below the credential rate) turns a
minute across every name one address tries. A password change counts per account: a stolen access
token gets no more guesses from more addresses. Every other group counts per client address.

Two limits an hour bound what is asked of one account from however many addresses; each is off
unless set. \`CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR\` counts the sign-ins to one name: whoever knows it
can use its turns up, which keeps the account's owner from signing in with it meanwhile, so set it
well above what a person needs (30, say). With it set, a name the database takes for an account's
though it is counted as another (MySQL's collation ignores control characters) finds no account.
\`CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR\` counts the changes
of password and the account deletions of one account together. A turn the throttle refused is not
counted in them, and a refusal answers 429 with \`Retry-After\`, as the throttle's does.

The cache holds no address, name or mail address in the clear: each is keyed by an HMAC of it
under \`APP_KEY\`, so changing \`APP_KEY\` starts every count afresh, and with no \`APP_KEY\` a
throttled route answers 500.
Only a refresh that fails is counted, and once its bucket is full only failures are refused: a page of
another site that fires refreshes from a visitor's browser never stops a refresh with a valid
token, but its refused requests are failures from the visitor's address, so the visitor's own
failing refresh (an expired or revoked token) may answer 429 rather than 401 until the bucket
empties. The GraphQL mutations take turns of the same buckets as their REST routes. The rates are read per request, so
\`php artisan config:cache\` is enough after changing them.

The throttles and the mail bound count in Laravel's cache, which must count atomically for parallel
requests not to share one turn: \`CACHE_STORE\` \`database\` (Laravel's default), \`redis\` or
\`memcached\` do; the \`file\` store does not count atomically, so do not use it for a deployment
taking parallel requests, and \`array\` keeps nothing between requests.

| Group | Routes | Rate per minute |
| --- | --- | --- |
| sign-in | \`POST /auth/local\`, \`GET /auth/local/callback\` (Strapi's password login, which Strapi leaves unthrottled), GraphQL \`login\`, per address and name given | \`CAMIS_AUTH_THROTTLE_PER_MINUTE\` (10) |
| register | \`POST /auth/local/register\`, GraphQL \`register\` | the same |
| recovery | \`POST /auth/forgot-password\`, GraphQL \`forgotPassword\`, per address and name given | the same |
| password-reset | \`POST /auth/reset-password\`, GraphQL \`resetPassword\` | the same |
| confirmation | \`POST /auth/send-email-confirmation\`, per address and name given | the same |
| provider | \`GET /connect/{provider}\` and its callback, \`GET /auth/{provider}/callback\` for another provider than \`local\` | the same |
| password-change | \`POST /auth/change-password\`, GraphQL \`changePassword\`, per account | the same |
| account-deletion | \`DELETE /users/me\`, per account | the same |
| refresh | \`POST /auth/refresh\`, failures only | \`CAMIS_REFRESH_THROTTLE_PER_MINUTE\` (60) |

A throttled request answers 429 \`RateLimitError\` in Strapi's error envelope, over REST with
\`Retry-After\`. A rate of 0, or one that is not a number, means 1 per minute: a typo cannot turn
the throttle off, nor lock every client out.

The client address is the one the request comes from. Behind a reverse proxy or load balancer
that Laravel does not trust, every client has the proxy's address, shares its buckets with every
other client and is throttled with them, and the request's own origin reads \`http\`. The
generated app does not trust any proxy by itself, since which addresses to trust belongs to the
deployment: add \`$middleware->trustProxies(at: ['10.0.0.0/8']);\` (the proxy's addresses, or
\`'*'\` when only the proxy can reach the app) inside \`->withMiddleware(...)\` in
\`bootstrap/app.php\`.

Every auth write (\`/auth/local\`, \`/auth/local/register\`, \`/auth/forgot-password\`,
\`/auth/reset-password\`, \`/auth/send-email-confirmation\`, \`/auth/refresh\`,
\`/auth/change-password\`, \`/auth/logout\`) and a GraphQL POST takes its body only as JSON: a
body whose \`Content-Type\` is not \`application/json\` or an \`application/*+json\` type answers
415 \`UnsupportedMediaTypeError\` in Strapi's error envelope, unread and uncounted. A text/plain
body or a form is what a page of another site can post with no CORS preflight; Strapi parses a
form, and it is refused here on purpose, whether its body is raw or PHP has already parsed it into
fields and files. A request with no body goes on as Strapi takes it. Laravel's priority sort runs
its own throttle ahead of route middleware it does not list, so \`camis scaffold\` adds
\`$middleware->prependToPriorityList(\\Illuminate\\Routing\\Middleware\\ThrottleRequests::class, \\App\\Http\\Middleware\\StrapiJsonBody::class);\`
beside the \`StrapiErrors\` line in \`bootstrap/app.php\`; on an app scaffolded before, add it by hand.

\`CAMIS_AUTH_HIDE_ACCOUNT_EXISTENCE\` (default \`true\`) keeps the auth routes from telling a
caller whether an account exists, where Strapi tells. With email confirmation on (the
users-permissions advanced setting), registration answers a new address and a registered one, or
a username already taken, alike: 200 \`{"email": ..., "sent": true}\`, after hashing the password
on both paths, and even when a concurrent registration takes the name first. The new address gets
its confirmation mail; a registered address, or the address given with a taken username, gets one
notice saying a registration was attempted with it, which names neither as taken
(\`account_emails\` in \`config/camis.php\`). A username is looked up as an address too, as Strapi
looks it up, so a username that is an email address other than the one registering is refused
with 400 \`ValidationError\` before any lookup. Over GraphQL, whose \`register\` payload must hold a
user, every such registration answers one error, \`ConfirmationPendingError\` (code
\`STRAPI_CONFIRMATION_PENDING_ERROR\`, "Check your email to finish registering").
\`/auth/send-email-confirmation\` answers every address \`{"email": ..., "sent": true}\` and mails
only an account that is neither confirmed nor blocked. Sign-in checks one password hash whether
or not an account matches, whatever the setting. With confirmation on, an account still to be
confirmed answers its right password as a wrong one does (400 \`ValidationError\` "Invalid
identifier or password", the same body and the same turn of the sign-in throttle), since
registration sets the password of a new account only: a caller who registered an address with a
password of their own would otherwise learn from the sign-in whether the address was new. Nothing
in that answer says to confirm, so a client should tell every refused sign-in to look for the confirmation mail
and offer to send it again (\`/auth/send-email-confirmation\`). Account mail (confirmation, recovery and these
notices) is sent after the answer, with no queue: under PHP-FPM or LiteSpeed the response is
finished first (\`fastcgi_finish_request\`), while under mod_php or \`php artisan serve\` the client
still waits for the mail, and its time shows. A mail that fails is logged, not answered. Each kind
of mail a caller can send to an address they name (the registration notice, the confirmation
resend, recovery) goes to one address at most \`CAMIS_ACCOUNT_MAIL_PER_HOUR\` times an hour
(default 3, floored at 1), whoever asks; a mail over the bound is skipped silently, so the answer
does not change. The bound weighs two costs: lower, it caps the unsolicited mail anyone can send
an address; but whoever spends an address's turns first, a stranger included, leaves its owner's
own request answered as sent, though no mail goes and the owner is told nothing until the hour is up.
The default burst of 3 leaves an owner a mail of their own unless someone is spending them on
purpose. A failure of the cache the bound counts in sends no mail.

A username containing "@", once folded (case, width and look-alikes such as a fullwidth "@"
removed), is read as an address, since the database's collation may read it as one: under MySQL's
\`utf8mb4_unicode_ci\` a fullwidth or small "@" compares equal to "@". Whether a name is taken is
still asked through that collation, so which names count as one depends on the database (SQLite
and PostgreSQL compare them as stored, MySQL ignores case, width and accents); the throttles fold
names whatever the database.

Without email confirmation registration cannot answer every address the same: a new account gets its token at
once, so a taken address or username still answers Strapi's 400 "Email or Username are already
taken". Turn confirmation on to hide it. What the setting leaves distinguishable: a new
registration's insert, a few milliseconds; the blocked error, which comes only after the account's
own password, which a registration cannot set for an account that exists; a person registering with their own address learns a
username is taken by getting the notice in place of a confirmation mail, which unique usernames make inherent; and an account whose stored hash has another cost, which
takes another time to check. Every account imported from Strapi is bcryptjs cost 10, so imported
accounts stay distinguishable by timing until their first sign-in, which stores the password again
at the configured cost. \`BCRYPT_ROUNDS=10\` closes that at once, at the price of hashing every new
password at cost 10 rather than Laravel's 12, a quarter of the work for anyone cracking a stolen
hash offline. \`false\` restores Strapi's answers (registration's \`{"user": ...}\`,
the resend's errors for a confirmed or blocked account) and sends mail inside the request.

Strapi's bcryptjs hashes (\`$2a$\`) are imported as PHP's (\`$2y$\`), and one stored by an earlier
import is read as PHP's at sign-in. A stored hash the configured hasher cannot verify fails as a
wrong password, logged for the operator, never a 500: changing \`HASH_DRIVER\` away from the driver
the stored hashes use makes every such account unable to sign in, answered as a wrong password,
until its password is reset.

In refresh mode every answer that issues an access token (sign-in, registration, refresh, password
change and reset) adds \`expiresIn\`, the seconds the token lasts (\`CAMIS_ACCESS_TOKEN_LIFESPAN\`), so
a client can renew it before it is refused. Strapi's answers have no such field; a legacy token's
answer is Strapi's own.

With \`CAMIS_JWT_MANAGEMENT=refresh\` a client may keep its refresh token in an httpOnly cookie
rather than the response body: for every request with \`CAMIS_SESSIONS_HTTP_ONLY=true\`, or per
request with the \`x-strapi-refresh-cookie: httpOnly\` header. The body stays the default, as in
Strapi. The cookie is always HttpOnly, and stricter than Strapi's by default:

| Variable | Default | Meaning |
| --- | --- | --- |
| \`CAMIS_SESSIONS_COOKIE_SECURE\` | \`true\` | \`false\` is honoured only with \`APP_ENV=local\` (browsers accept a Secure cookie from \`http://localhost\`) |
| \`CAMIS_SESSIONS_COOKIE_SAME_SITE\` | \`strict\` | A frontend on another site (not the API's own domain or a subdomain of it) needs \`none\` |
| \`CAMIS_SESSIONS_COOKIE_PATH\` | \`/api/auth\` | Sent to every route under \`/api/auth\` (refresh and logout read it), and to no content route |
| \`CAMIS_SESSIONS_COOKIE_DOMAIN\`, \`CAMIS_SESSIONS_COOKIE_NAME\` | host only, \`strapi_up_refresh\` | As in Strapi |

The cookie lasts until its session's absolute expiry (\`CAMIS_MAX_REFRESH_TOKEN_LIFESPAN\`), not
just the browser session.

On \`/auth/refresh\` the cookie is the only credential, and a browser attaches it to a request any
site makes. It is taken only from a request whose \`Origin\` is this app's own (\`APP_URL\` or the
request's own scheme and host) or a CORS origin allowed credentials, or from a request with no
\`Origin\` that carries \`X-Requested-With\` or \`x-strapi-refresh-cookie\` (headers a page of
another site cannot send without a preflight CORS refuses). Anything else answers 403
\`ForbiddenError\`. A refresh token sent in the JSON body is unaffected. Behind a TLS-terminating
proxy, trust it as above so the request's own origin reads \`https\`.

### Upgrading

- A browser client on another origin that sends the refresh cookie needs its origin listed in
  \`CAMIS_CORS_ORIGIN\`: with \`*\` credentials are no longer allowed.
- A cookie refresh with neither an allowed \`Origin\` nor one of the two headers is refused:
  send \`x-strapi-refresh-cookie: httpOnly\` (Strapi's own header) or \`X-Requested-With\`.
- The cookie moved to \`Path=/api/auth\`, \`SameSite=Strict\`, \`Secure\` and a Max-Age. A cookie set
  before, at \`/\` for the browser session, stays until the browser closes; the new one is sent
  first and wins, but logout clears only the new path. A deployment served over plain HTTP outside
  local development must move to HTTPS, and a frontend on another site must set
  \`CAMIS_SESSIONS_COOKIE_SAME_SITE=none\`.
- \`/auth/refresh\`, \`/auth/change-password\` and \`GET /auth/{provider}/callback\` are now
  throttled, and each group of credential routes counts on its own: raise
  \`CAMIS_REFRESH_THROTTLE_PER_MINUTE\` or \`CAMIS_AUTH_THROTTLE_PER_MINUTE\` if many clients
  share one address, then re-run \`php artisan config:cache\`.
- A sign-in, recovery mail or confirmation mail counts per address and the name it gives, under
  the per-address \`CAMIS_AUTH_ADDRESS_THROTTLE_PER_MINUTE\`: raise it for an office or a
  carrier-grade NAT where many users sign in from one address. A password reset has a bucket of
  its own, no longer shared with recovery mails.
- A throttled request answers 429 with Strapi's error body, \`RateLimitError\` and
  "Too many requests, please try again later.", and \`Retry-After\`, where it answered Laravel's
  own 429 body.
- A username or email longer than 255 characters is refused on registration and on
  \`POST\`/\`PUT /users\`, and a sign-in identifier that long is refused unread, as a wrong one.
- A string field of the auth and \`/users\` routes given a number, boolean, null, array or
  object answers 400 \`ValidationError\` with yup's message, as Strapi's strict validation does,
  where a number was taken as its string and an array or object answered 500. \`POST /users\`
  takes a single role id.
- \`CAMIS_AUTH_HIDE_ACCOUNT_EXISTENCE\` is on by default. With email confirmation on, registration
  answers \`{"email": ..., "sent": true}\` for every address, where a new account answered
  \`{"user": ...}\` and a taken address or username answered 400 (it is now told by mail), and
  \`/auth/send-email-confirmation\` answers \`{"email": ..., "sent": true}\` for every address,
  where a confirmed or blocked account answered an error. A failed mail is logged where it
  answered "Error sending confirmation email". Set it to \`false\` for Strapi's answers.
- With accounts hidden and email confirmation on, an account still to be confirmed answers its right password as a wrong one
  does, 400 \`ValidationError\` "Invalid identifier or password", where it answered 400
  \`ApplicationError\` "Your account email is not confirmed": a client should tell every refused
  sign-in to look for the confirmation mail.
- On the Strapi API style, a version published before this change holds a json field (and a blocks field) as a JSON string, because publishing encoded the stored text a second time.
  Such a version answers the field as a string until the document is published again:
  publish affected documents again after upgrading. This cannot be repaired automatically,
  since a JSON string is itself a valid json value.
- An auth write or a GraphQL POST whose body is not JSON answers
  415 \`UnsupportedMediaTypeError\`: a client posting a form or text/plain must send
  \`Content-Type: application/json\`.
- In refresh mode the answers that issue an access token add \`expiresIn\`.
- With accounts hidden, a username that is an email address other than the one registering is
  refused with 400 \`ValidationError\`; the notices for a taken address and a taken username are one
  (\`account_emails.registration_attempted\`), and over GraphQL a registration waiting on its email
  answers \`ConfirmationPendingError\`, where the account was made but the answer failed.
- Account mail to one address is bounded by \`CAMIS_ACCOUNT_MAIL_PER_HOUR\` (default 3) per kind.
- Strapi's \`POST /admin/login\` and the admin panel's sign-in check one password hash whether or
  not the email names an account; the panel's needs \`CamisAuthServiceProvider\` in
  \`bootstrap/providers.php\` (see Admin sign-in).
- Imported \`$2a$\` hashes sign in, a hash the hasher cannot verify answers as a wrong password
  instead of 500, and a sign-in stores a hash of another cost again at the configured one.
- Add \`$middleware->prependToPriorityList(\\Illuminate\\Routing\\Middleware\\ThrottleRequests::class, \\App\\Http\\Middleware\\StrapiJsonBody::class);\`
  to an app scaffolded before, beside the \`StrapiErrors\` line in \`bootstrap/app.php\`.
- An entry created or updated without a field the grant assigns (an \`owner\` taken from the
  session, say) is accepted, where a required one answered 400 "owner must be defined"; the
  body's value for a field the grant assigns is still never taken.
- \`PUT /users\` refuses a \`role\` that is not a single role id with 400 \`ValidationError\`, where
  \`true\` was taken as a role id.
- Logout without \`scope\` or \`deviceId\` ends the session of the access token it is sent with,
  where it ended the refresh cookie's; it clears the cookie only when the cookie named a session it
  ended, so another tab's newer sign-in keeps its cookie.
- Every answer (the API's, the admin panel's, Laravel's own such as a CORS preflight or a 405,
  \`CAMIS_FORCE_HTTPS\`'s redirect and refusal, and a failure while the app starts) carries
  \`X-Content-Type-Options\`, \`Referrer-Policy\`, \`X-Frame-Options\`, \`Permissions-Policy\` and a
  \`Content-Security-Policy\` for JSON or for a page (see Production settings) once
  \`bootstrap/app.php\` hands the app to \`CamisBootstrap\`. An empty variable turns one off. HSTS,
  \`CAMIS_FORCE_HTTPS\` and the content API throttle stay off until their variables are set.
- Debug is off outside \`APP_ENV\` \`local\`, \`development\` and \`testing\`, whatever \`APP_DEBUG\`
  says: a misspelt or missing \`APP_ENV\` runs without it.`;

/** A user deleting their own account, with the rows they own. */
const accountDeletionSection = `

## Deleting an account

\`DELETE /api/users/me\` deletes the signed-in user's own account: every row of every content type
whose grants assign an owner from the session (\`assign: { owner: "user.id" }\`) that the user owns,
then the user's sessions and tokens, then the user, in one database transaction. It takes no id, so
a session deletes no account but its own. It answers 200 with the user as \`DELETE /api/users/:id\`
answers it, and clears the refresh cookie when one is used; 403 without a session, as
\`GET /api/users/me\` and Strapi answer; 401 for a full-access API token (no account), 403 for a
token without the action; 401 for a blocked or unconfirmed account; 429 once its bucket is full
(see the table above). The bucket counts per account, read from the session and never from the
body, so no body a caller sends gives it a fresh turn.

The body is \`{ "password": "..." }\`, the account's current password: a missing or wrong one answers
400 \`ValidationError\` "The provided current password is invalid", so a copied access token alone
cannot delete an account. Set \`CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD\` to \`false\` (or \`0\`) to
stop asking for it; any other value, or none, keeps asking. An account with no password (one signed in through a
provider) cannot delete itself while it is asked: it can set one through the recovery mail first.
The body is taken only as JSON (415 otherwise); an empty body is fine when the password is not asked.

Each owned row is deleted as the content API deletes one, with its components, media links, link
rows, webhooks and lifecycle hooks; a type holding a key to another owned type goes first. Rows the
user does not own stay. A row of another content type that links to a deleted row keeps the delete
behaviour that link has: set to null where its target keeps several rows per entry (draft and
publish, locales), refused otherwise. A refused key, from such a link or from a row naming the user
through a relation no grant assigns, fails the whole deletion and leaves everything as it was,
answered 400 \`ValidationError\` "Validation failed" as the content API answers a refused key. An administrator's \`DELETE /api/users/:id\` deletes the same way, the user's rows with it.`;

/** Strapi's GraphQL endpoint: its library, its route outside /api, and its parsed-schema cache. */
const graphqlSection = `

## GraphQL

\`/graphql\` serves Strapi 5's GraphQL content API through the same REST controllers, grants and
populate. It needs \`composer require webonyx/graphql-php:^15.19\` (\`camis scaffold filament
--graphql\` runs it), and \`bootstrap/app.php\` must load \`routes/graphql.php\` in \`withRouting\`'s
\`then:\` callback, inside the \`api\` middleware group (\`--graphql\` adds that too), so
\`route:cache\` keeps it. The first request parses \`graphql/schema.graphql\` into
\`bootstrap/cache/camis-graphql.php\`, which opcache then serves; it is rebuilt whenever the schema
changes, so that directory must stay writable, as Laravel's own caches need it to be.
\`CAMIS_GRAPHQL_DEFAULT_LIMIT\` (default 10) and \`CAMIS_GRAPHQL_MAX_LIMIT\` (default -1, no cap)
are Strapi's graphql \`defaultLimit\` and \`maxLimit\`.`;

/** Strapi's OpenAPI document and the Swagger UI page beside it, both static files. */
const documentationSection = `

## API documentation

\`/documentation\` is Swagger UI reading \`public/documentation/openapi.json\`, Strapi 5's OpenAPI 3.1
document for this API, written by \`camis build\` from the IR. Both are static files under
\`public/\`, so the web server sends them without starting PHP, and they change only when the
project is rebuilt. The page loads Swagger UI from jsDelivr, pinned to one release and checked
against its integrity hash. Anyone who can reach the site can read the document, as with
Strapi's documentation plugin by default; to keep it private, protect \`public/documentation/\`
in the web server (an \`.htaccess\` with basic auth on Apache) or build without
\`documentation\`.`;

/** Strapi's data import: moving a Strapi project's content, files and settings in. */
const transferSection = `

## Moving data in from Strapi

\`php artisan strapi:import --file=export.tar.gz.enc --key=…\` reads an archive Strapi's
\`strapi export\` wrote (encrypted with \`--key\`, or \`.tar\` / \`.tar.gz\` from \`--no-encrypt\`) and,
as \`strapi import\` does, replaces this app's content with it: every entry keeps its documentId, timestamps, components, links, draft and
published versions and locales, and the files' bytes go to the upload disk. \`--only\` and
\`--exclude\` take Strapi's \`content\`, \`files\` and \`config\`; \`--force\` skips the prompt. Users
are matched by email and keep their password hashes, so they sign in as before; accounts the
archive lacks, such as the admin's, are kept. A user's Strapi role becomes the camis role of the
same name, else the default one. Roles' permissions are the IR's grants, so they are not written
here: \`camis import strapi <project> --roles-from export.tar.gz.enc --key=…\` turns the archive's
roles into the roles file, and this import names each role whose permissions differ from it. The import refuses an archive holding a content type or attribute this project
lacks, and names each one. On shared hosting without a shell, use Settings › Data transfer
(below).

An archive holds no API or transfer tokens, so \`php artisan strapi:import-tokens
--database=<Strapi's database> --encryption-key=…\` reads them from the Strapi project's database (a
SQLite file's path, or a URL such as \`mysql://user:password@host/database\`). With
\`API_TOKEN_SALT\` and \`TRANSFER_TOKEN_SALT\` set to the Strapi project's, every key its clients
hold keeps working; given its \`ENCRYPTION_KEY\`, the admin can show an API token's key again.

## Moving data out to Strapi

\`php artisan strapi:export --file=export --key=…\` writes the archive Strapi's \`strapi export\`
writes (\`export.tar.gz.enc\`; \`--no-encrypt\` and \`--no-compress\` drop a step), which
\`strapi import\` reads into a Strapi project generated from the same IR (\`camis build\` with the
Strapi target). It holds every entry with its documentId, timestamps, components, links, draft
and published versions and locales; the media library and its files' bytes; every account with
its password hash, including any Filament admin kept in the same table; the roles, each with
Strapi's default users-permissions actions and the IR's grants; and the users-permissions,
locale and webhook settings. \`--only\` and \`--exclude\` take \`content\`, \`files\` and \`config\`.

## Data transfer without a shell

Settings › Data transfer runs the same export and import from the admin, for whoever may change
accounts. An export downloads through a link that works for ten minutes and is removed once
sent. An import takes an uploaded archive, or one put in \`storage/app/private/strapi-transfer\`
by FTP when it is larger than the host accepts in an upload (PHP's \`upload_max_filesize\` and
\`post_max_size\`, and Livewire's 12 MB \`temporary_file_upload\` rule), and asks before replacing
the content. Both run inside one web request, so a large project needs a host that lets PHP run
past its \`max_execution_time\`; where it does not, run the commands locally against the
production database.

## Transfer tokens

Settings › Transfer Tokens makes Strapi's transfer tokens; set \`TRANSFER_TOKEN_SALT\` to the
Strapi project's own to keep its tokens' hashes (unset, the app key salts them). A token is shown
once. \`strapi transfer --to/--from\` reaches \`/admin/transfer/runner/*\` and is checked as Strapi
checks it, but the transfer itself needs a WebSocket server, which PHP under FPM cannot keep, so a
valid token is answered 501: move the data with \`strapi:export\` and \`strapi:import\` instead,
or from the Strapi project with strapi-plugin-camis, which pushes to \`/admin/transfer/push\` and
pulls from \`/admin/transfer/pull\` over plain HTTP with the same tokens.`;

/** The Strapi API style's response headers and https switch (config/camis-http.php). */
const headersSettings = `

### Response headers and https

\`CamisSecurityHeaders\` sets these on every answer: the content API, Strapi's admin API under
\`/admin\`, the transfer routes, hand-written routes, the admin panel's pages and redirects, Laravel's
own answers (a missing route, a wrong method, a CORS preflight) and a failure while the providers
start. \`CamisBootstrap\` listens for every answer from \`bootstrap/app.php\`, before any provider
registers. A JSON answer gets the JSON policy, which forbids everything a page loads; an HTML page
gets the page policy, which leaves its scripts and styles to it (Filament and Livewire run inline
ones); any other answer, a file or a download, gets neither. An answer PHP sends before Laravel can
(a fatal error) carries \`nosniff\`, \`DENY\`, \`no-referrer\` and the JSON policy. No answer carries
\`X-Powered-By\`. An empty value sends no such header (\`CAMIS_X_FRAME_OPTIONS=\`), and a header a
route sets itself is kept.

| Variable | Default | Header |
| --- | --- | --- |
| \`CAMIS_X_CONTENT_TYPE_OPTIONS\` | \`nosniff\` | \`X-Content-Type-Options\` |
| \`CAMIS_REFERRER_POLICY\` | \`no-referrer\` | \`Referrer-Policy\` |
| \`CAMIS_X_FRAME_OPTIONS\` | \`DENY\` | \`X-Frame-Options\` |
| \`CAMIS_PERMISSIONS_POLICY\` | no sensors, camera, microphone, geolocation, payment or usb | \`Permissions-Policy\` |
| \`CAMIS_CONTENT_SECURITY_POLICY\` | \`default-src 'none'; frame-ancestors 'none'\` | \`Content-Security-Policy\`, on JSON answers |
| \`CAMIS_PAGE_CONTENT_SECURITY_POLICY\` | \`base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'\` | \`Content-Security-Policy\`, on HTML answers |
| \`CAMIS_HSTS_MAX_AGE\` | \`0\` (none) | \`Strict-Transport-Security\` on every answer once above 0 (\`31536000\` is a year); a browser takes it over https alone, so it reaches browsers behind a proxy that ends TLS too |
| \`CAMIS_HSTS_INCLUDE_SUBDOMAINS\`, \`CAMIS_HSTS_PRELOAD\` | \`false\` | Add \`includeSubDomains\` and \`preload\`: set them only when every subdomain is served over https, since browsers keep the rule for the max age |

\`CAMIS_FORCE_HTTPS\` (default \`false\`), when \`true\`, makes every URL the app builds https,
redirects a plain http \`GET\` or \`HEAD\` to the same URL over https with 308, and refuses any other
plain http request with 403 \`ForbiddenError\` "HTTPS is required" in Strapi's error body, for every route, the admin
panel included: a write's body and credentials have already crossed the network in the clear, so
it is refused rather than replayed. Behind a proxy or load balancer that ends TLS, Laravel must
trust it (\`$middleware->trustProxies(at: [...])\`, as Sign-in sessions says) to read https from
\`X-Forwarded-Proto\`: untrusted, every request reads http and is redirected again and again. A
health check over plain http gets the redirect too; point it at https or at Laravel's \`/up\` through
the proxy. Files the web server sends itself from \`public/\` (uploads among them) get neither
the headers nor the redirect: set those in the web server.

The redirect goes to the request's own host, as the client named it in \`Host\` (or a trusted
proxy in \`X-Forwarded-Host\`), so a request naming another host would be sent there. Have Laravel
refuse an unexpected host: \`$middleware->trustHosts()\` inside \`->withMiddleware(...)\` trusts
\`APP_URL\`'s host and its subdomains, and \`$middleware->trustHosts(at: ['api.example.com'])\`
names more. A request for any other host then answers 400 before any route runs. Laravel does not
check it while \`APP_ENV\` is \`local\`.

\`camis scaffold\` registers both in \`bootstrap/app.php\`; on an app scaffolded before, add inside
\`->withMiddleware(...)\` (\`camis build\` warns until it is there):

\`\`\`php
if (class_exists(\\App\\Http\\Middleware\\CamisSecurityHeaders::class)) {
    $middleware->prependToGroup('api', \\App\\Http\\Middleware\\CamisSecurityHeaders::class);
    $middleware->append(\\App\\Http\\Middleware\\CamisForceHttps::class);
}
\`\`\``;

/** The content API's throttle (StrapiRestThrottle), served with users-permissions. */
const restThrottleSettings = (graphql: boolean): string => `

### Content API throttle

\`CAMIS_REST_THROTTLE_PER_MINUTE\` (default \`0\`: off, as Strapi) bounds the requests each client
address makes to the content API in a minute: every content route (lists, entries, searches and
writes), the upload routes, \`/users\`, \`/users/me\`, the session's own routes, the role routes
(reads and writes), the permissions read, \`/i18n/locales\`${graphql ? ", `/email` and `/graphql` (a GraphQL request is one turn,\nwhatever it runs)" : " and `/email`"} share one bucket per client address, refused requests included. A request over
it answers 429 \`RateLimitError\` in Strapi's error body with \`Retry-After\` (exposed to browsers
through CORS). The credential routes keep their own buckets and take no turn of it (see Sign-in
sessions), nor does a password change or an account's deletion.

A request an API token authenticates is not counted per client address, so a scheduled client
writing many rows is not throttled as a browser is: \`CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE\` (default
\`0\`: uncounted) bounds each token per token instead. A token sent to a route Strapi opens with
\`auth: false\` is not read there, so that request counts per client address. Behind a proxy Laravel
does not trust, every client shares the proxy's address and so one bucket.`;

/** camis:token, where the app keeps API tokens. */
const tokenSettings = `

### API tokens from the command line

\`php artisan camis:token\` makes an API token as Settings › API Tokens does, from a script: it prints
the key once on stdout, and nothing else there (its messages go to stderr), so a script can capture
it. A custom token takes a JSON file holding an array of action names (\`["api::book.book.find"]\`),
each one a custom token can be given on the admin page; \`--lifespan\` is \`7\`, \`30\`, \`90\` (days) or
\`unlimited\` (the default); \`--type\` is \`read-only\` (the default), \`full-access\` or \`custom\`.

\`\`\`sh
php artisan camis:token ingest --type=custom --permissions=ingest-actions.json --lifespan=90 --description="nightly import" > ingest.key
\`\`\`

A name already taken is refused unless \`--regenerate\` is given: the token then gets a new key, its
old one stops working at once, the settings given replace its own (the others are kept), and its
lifespan starts again. Rotate a token by running the same command with \`--regenerate\` and handing
the new key to its client. It exits non-zero with a message on stderr on any problem.

A token stands for no role and no user, so it is held to no condition a role's grant carries: a
custom one too reads and writes every entry of the types its scopes name, where the Strapi target
refuses it such a type. A full-access token's write of one type can also move entries of another,
through a relation that shows on both; a custom one is refused that (403) whatever its scopes, and
writes the relation from the side of the entry that moves. A field a grant assigns from the session
user stays empty on what a token creates. The gap report lists the types (\`apiCustomToken\`); give a
client that should see only some entries an account with a role.`;

const productionSection = ({
  strapiApi,
  restThrottle,
  tokens,
  graphql,
  adminPanel,
  layout,
}: {
  strapiApi: boolean;
  restThrottle: boolean;
  tokens: boolean;
  graphql: boolean;
  adminPanel: boolean;
  layout: StorageLayout;
}): string => `## Production settings

Set these in the production \`.env\` before the app takes public traffic, then run
\`php artisan config:cache\` again (and \`php artisan route:cache\`):

| Variable | Production value | Why |
| --- | --- | --- |
| \`APP_ENV\` | \`production\` | Laravel's production behaviour; \`local\` relaxes checks meant for development |
| \`APP_DEBUG\` | \`false\` | With \`true\` an error answers with its stack trace, the environment and the queries${strapiApi ? "; `CamisBootstrap` keeps it off outside `local`, `development` and `testing` whatever it says" : ""} |
| \`APP_KEY\` | \`php artisan key:generate\` once, then kept | ${tokens ? "It encrypts sessions and cookies and the copy of each API token's key; a new one signs the admin panel out, loses those copies and, while `API_TOKEN_SALT` / `TRANSFER_TOKEN_SALT` are unset, makes every API and transfer token stop verifying, since the app key salts their hashes." : adminPanel ? "It encrypts sessions and cookies; a new one signs the admin panel out." : "It encrypts sessions and cookies; a new one makes those already set unreadable."} |${tokens ? "\n| `API_TOKEN_SALT` | a long random value: set once and keep (`TRANSFER_TOKEN_SALT` too) | It salts each API token's hash in place of the app key; a new one makes every API token stop verifying |" : ""}
| \`APP_URL\` | \`https://\` and the site's own address | Links, mails and redirects are built from it |
| \`CACHE_STORE\` | \`database\` (Laravel's default), \`redis\` or \`memcached\` | Throttles count in the cache and must count atomically for parallel requests: not \`file\`, which does not, nor \`array\`, which keeps nothing between requests${layout === "strapi" ? "; `database` needs its tables, which First deploy makes" : ""} |${strapiApi ? "\n| `CAMIS_CORS_ORIGIN` | the frontends' origins, never `*` | `*` lets any site's pages call the API from a visitor's browser (see CORS) |" : ""}${restThrottle ? "\n| `CAMIS_JWT_LIFESPAN` | seconds a sign-in's token lasts | The Strapi API style signs its own tokens; Sanctum's expiry is not what bounds them |" : ""}

The web server's user must be able to write \`storage/\` and \`bootstrap/cache\` (Laravel's logs,
sessions, compiled views and caches${graphql ? ", and GraphQL's parsed schema" : ""}), and nothing else in the app:

\`\`\`sh
chmod -R u+rwX,g+rwX storage bootstrap/cache
chgrp -R www-data storage bootstrap/cache   # the web server's group
\`\`\`${strapiApi ? headersSettings : ""}${restThrottle ? restThrottleSettings(graphql) : ""}${tokens ? tokenSettings : ""}

`;

/** A host whose document root is the app directory rather than public/. */
const documentRootSection = `## Document root at the app directory

Point the document root at \`public/\` whenever the host allows it. Where it cannot (the site's
root is the app directory itself), Apache with mod_rewrite can forward every request into
\`public/\` with this \`.htaccess\` in the app directory, so \`.env\`, \`storage/\`, \`vendor/\` and
the rest are never served; without mod_rewrite it refuses everything rather than serve those files:

\`\`\`apache
<IfModule mod_rewrite.c>
    RewriteEngine On
    RewriteCond %{REQUEST_URI} !^/public/
    RewriteRule ^(.*)$ public/$1 [L]
</IfModule>
<IfModule !mod_rewrite.c>
    Require all denied
</IfModule>
\`\`\`

It assumes the app answers at the root of its domain; \`public/.htaccess\`, which camis writes, takes
it from there. Apache reads an \`.htaccess\` file only where \`AllowOverride\` lets it (\`All\`, or
\`FileInfo\` and \`AuthConfig\` for these lines): under \`AllowOverride None\`, Apache's default, the
file is ignored and the app directory is served as it is, \`.env\` included. So check after
uploading that \`/.env\` answers 404.

`;

/** What DEPLOY.md adds for the opt-in features this build includes. */
export interface DeployExtras {
  graphql?: boolean;
  documentation?: boolean;
  /** \`strapi:import\` and \`strapi:export\`: the Strapi API style over Laravel storage. */
  transfer?: boolean;
  /** The IR declares schedules (routes/schedule.php). */
  schedules?: boolean;
  /** Strapi's MCP server: the Strapi API style with roles, so admin tokens to sign in with. */
  mcp?: boolean;
  /** config/cors.php: the Strapi API style, on either storage layout. */
  cors?: boolean;
  /** users-permissions' sessions and credential routes: the Strapi API style over Laravel storage. */
  sessions?: boolean;
  /** The project has hooks on its accounts. */
  accountHooks?: boolean;
  /** The section on changes of address, where the app serves them. */
  emailChange?: string | undefined;
  /** The served endpoints, whose declared guards their routes check (config/camis-endpoints.php). */
  endpoints?: Endpoint[];
  /** A type's PUT creates its entry when none has the key (upsertBy): StrapiUpserts locks it. */
  upserts?: boolean;
  /** API tokens and camis:token: the Strapi API style over Laravel storage, with roles. */
  apiTokens?: boolean;
  /** Each many-to-many relation of a type to itself, by its name, and its table. */
  selfRelations?: readonly (readonly [string, string])[];
}

// Where Laravel serves routes/api.php, which camis writes the endpoints into.
const LARAVEL_API_PREFIX = "/api";

/** What a type's many-to-many relations to itself keep, and lose; `tables` by relation. */
const selfRelationsParagraph = (tables: readonly (readonly [string, string])[]): string => `
A many-to-many relation of a type to itself has a table of its own, named by its field:

${tables.map(([name, table]) => `- \`${name}\`: \`${table}\``).join("\n")}

Each stands alone: two sides declared as two fields do not follow each other. Where they are one
relation, declare one field and name the other side as its \`inverse\`. Renaming the field starts an
empty table, as renaming any field starts an empty column. \`php artisan migrate\` leaves the old table,
whose links \`INSERT INTO <new table> SELECT * FROM <old table>;\` then copies;
\`php artisan camis:schema-sync\`, which the Strapi API style has, drops it and says so.
`;

/** The IR endpoints' declared guards, checked at their routes before their handlers run. */
const endpointGuardsSection = (guarded: Endpoint[]): string => `

## Endpoint guards

These endpoints' routes check the guards the IR declares before the hand-written handler runs, in
this order: a cross-origin preflight is answered; a caller over the throttle answers 429
\`RateLimitError\` with \`Retry-After\` (refused requests count too); a body whose \`Content-Type\`,
without its parameters, is not listed answers 415 \`UnsupportedMediaTypeError\`, as does a body
sent with no \`Content-Type\`; where a size limit is set, a body sent with any
\`Content-Encoding\` but \`identity\` answers 415 too (its size on the wire says nothing of its
size once inflated), and a body larger than the limit, by its \`Content-Length\` or by the bytes
actually sent, answers 413 \`PayloadTooLargeError\`. Laravel decodes a JSON body when it
receives the request, before any route runs, so for JSON the size limit keeps the body from the
handler, not from that decoding; PHP's \`post_max_size\` bounds it there.

${endpointGuardsTable(guarded, LARAVEL_API_PREFIX)}

A throttle's variable overrides its rate when it is a whole number in ASCII digits, floored at 1;
any other value keeps the declared rate (an empty one, \`1e3\`, a sign or words); re-run
\`php artisan config:cache\` after changing it. It counts per client address in Laravel's cache, an
IPv6 caller by its /64 (the block one subscriber is given), keyed by an HMAC of the address under
\`APP_KEY\`, so the cache holds no address; the cache store applies to it as well. Its windows
are fixed minutes, so a caller can make up to twice its rate across the turn of a window. Grouping
IPv6 by /64 puts callers who share one in a single count: those behind one NAT64, Teredo clients
of one relay, every host of a shared /64. The key is an HMAC under \`APP_KEY\`, so changing \`APP_KEY\`
starts every count afresh; with no \`APP_KEY\` the throttled routes answer 500.

The client address is the one Laravel reads from the request: behind a reverse proxy or load
balancer Laravel does not trust, every caller shares the proxy's address, and so one count, and
the throttle refuses them all together. Trust the proxy as Sign-in sessions says, with
\`$middleware->trustProxies(at: [...])\` in \`bootstrap/app.php\` naming the proxy's addresses;
trusting \`'*'\` while clients can reach the app directly lets each one name its own address in
\`X-Forwarded-For\`, and so pass the throttle.

A public endpoint asks no credentials and no role: its route runs the guards, then the handler,
which is its only authorization. On an endpoint that is not public, the route checks the caller's
credentials first, before any guard, then the guards, then the roles the IR lists (403), then the
handler. Every public endpoint's contract in \`app/Hooks/Contracts\`, guarded or not, now says
that its handler is its only authorization, so regenerating changes that generated file in an
existing project; the hand-written handler is not touched.

An endpoint with a cross-origin column (\`none\`: no request header beyond those always allowed)
answers browsers on any origin itself, without
credentials, refusals included, whatever \`CAMIS_CORS_ORIGIN\` says; its preflight allows its
method and exactly the listed headers. Laravel's CORS answers every other route as before, and must
be left off these routes, which \`camis scaffold\` does in \`bootstrap/app.php\`; on an app scaffolded
before, add inside \`->withMiddleware(...)\`:

\`\`\`php
if (class_exists(\\App\\Http\\Middleware\\StrapiEndpointCors::class)) {
    \\Illuminate\\Http\\Middleware\\HandleCors::skipWhen(\\App\\Http\\Middleware\\StrapiEndpointCors::answers(...));
}
\`\`\``;

/** The lock a PUT that may create its entry takes, and the cache store it needs. */
const upsertsSection = `

## Writes that create their entry

A \`PUT\` whose key names its entry creates the entry when none has that key. One write of a key
runs at a time (\`App\\Support\\StrapiUpserts\`), so two writes of one new key do not both create
it: the second waits up to 10 seconds and then updates the first's entry, or answers 503
\`ServiceUnavailableError\` for the client to try again. The lock is taken in Laravel's cache, which
every process serving the API must share: \`CACHE_STORE\` \`file\` (on one host), \`database\`,
\`redis\` or \`memcached\` hold it; \`array\` keeps it in one process, where it locks nothing.`;

const mcpSection = `

## MCP server

Strapi's MCP server answers at \`POST /mcp\`, off until \`CAMIS_MCP_ENABLED=true\` (Strapi's
\`server.mcp.enabled\`). A client signs in with an admin token from Settings › Admin Tokens and
sees the Content Manager's and the Media Library's tools its permissions reach, never more than
the token's owner holds. Each request is answered on its own, so it needs no sticky sessions
behind a load balancer; set \`CAMIS_MCP_ENABLED\` before \`php artisan config:cache\`.`;

const accountHooksSection = `

## Hooks on accounts

A hook on the built-in User runs from \`app/Observers/CamisUserObserver.php\`, whichever code saves
the \`User\` model. \`CamisAuthServiceProvider\` registers it, so \`bootstrap/providers.php\` must
list that provider (with the Strapi storage layout the generated model declares it instead).
\`afterPasswordChange\` runs once an account's stored password is another one, in the same
transaction where the write has one, and throwing there undoes the change. What cannot be undone (a
mail, a call to another service) belongs after the commit, or it is sent for a change that was
rolled back: \`DB::afterCommit(fn () => ...)\`, or a job dispatched with \`->afterCommit()\`. A hook is given only the fields it names, never the password. \`saveQuietly()\`,
\`User::query()->update()\` and SQL run none.`;

const schedulesSection = `

## Scheduled tasks

The IR's schedules (Strapi's cron tasks) are in \`routes/schedule.php\`, each running a
hand-written class in \`app/Hooks\`. They run only where something calls Laravel's scheduler
every minute; on a host with cron, add

\`\`\`cron
* * * * * cd /path/to/app && php artisan schedule:run >> /dev/null 2>&1
\`\`\`

Without it nothing else breaks: the tasks just do not run. \`php artisan schedule:list\` shows
them, and \`php artisan schedule:test\` runs one now. \`camis scaffold\` loads the file from
\`routes/console.php\`; on an app scaffolded before it did, add
\`if (is_file(__DIR__.'/schedule.php')) { require __DIR__.'/schedule.php'; }\` there.`;

const guardSection = (endpoints: Endpoint[]): string => {
  const guarded = endpoints.filter(isGuardedEndpoint).sort((a, b) => a.name.localeCompare(b.name));
  return guarded.length === 0 ? "" : endpointGuardsSection(guarded).slice(2) + "\n\n";
};

// Generator-owned deployment guide for the overlaid Laravel app. Regenerated on every run.
export const deployFile = (
  layout: StorageLayout = "laravel",
  {
    graphql = false,
    documentation = false,
    transfer = false,
    schedules = false,
    mcp = false,
    cors = false,
    sessions = false,
    accountHooks = false,
    emailChange,
    endpoints = [],
    upserts = false,
    apiTokens = false,
    selfRelations = [],
  }: DeployExtras = {},
): GeneratedFile => ({
  path: "DEPLOY.md",
  content: `<!-- @camis:generated — do not edit -->

# Deploying this camis-generated Filament app

${intro(layout)}

## Database — selected purely by environment

${databaseIntro(layout)}

\`\`\`ini
# sqlite (simplest; shared hosting friendly)
DB_CONNECTION=sqlite
# then: touch database/database.sqlite

# mysql
DB_CONNECTION=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_DATABASE=app
DB_USERNAME=app
DB_PASSWORD=secret

# pgsql
DB_CONNECTION=pgsql
DB_HOST=127.0.0.1
DB_PORT=5432
DB_DATABASE=app
DB_USERNAME=app
DB_PASSWORD=secret
\`\`\`

A relation's \`onDelete\` is stated on the foreign key its table's create migration makes. A
database an earlier build migrated keeps the constraint it had when \`onDelete\` is set or
changed later: \`camis build\` prints, for each such relation, the migration of your own (under
\`protected/database/migrations\`) that drops the foreign key and adds it again.
${selfRelations.length === 0 ? "" : selfRelationsParagraph(selfRelations)}
## First deploy

${firstDeploy(layout)}

${productionSection({ strapiApi: cors, restThrottle: sessions, tokens: apiTokens, graphql, adminPanel: layout !== "strapi", layout })}${layout === "strapi" ? "" : adminSection}${cors ? corsSection.slice(2) + "\n\n" + captchaSection(graphql).slice(2) + "\n\n" : ""}${sessions ? sessionsSection.slice(2) + "\n\n" + accountDeletionSection.slice(2) + "\n\n" : ""}${accountHooks ? accountHooksSection.slice(2) + "\n\n" : ""}${emailChange === undefined ? "" : emailChange + "\n"}${graphql ? graphqlSection.slice(2) + "\n\n" : ""}${documentation ? documentationSection.slice(2) + "\n\n" : ""}${transfer ? transferSection.slice(2) + "\n\n" : ""}${schedules ? schedulesSection.slice(2) + "\n\n" : ""}${mcp ? mcpSection.slice(2) + "\n\n" : ""}${upserts ? upsertsSection.slice(2) + "\n\n" : ""}${guardSection(endpoints)}## Failed queries in the log

Laravel writes a failed query's values into the exception it reports, and MySQL and PostgreSQL quote
the one they refused: an address or a password's hash in the log. \`CamisFailedQueries\` takes them
out before the log, or an error tracker, is given the exception: what is left is the SQLSTATE, the
driver's code, the connection and the statement with its placeholders, or the statement's first word
where it may hold a value of its own. To see the values, repeat the query in development. A failed
queue job's row in \`failed_jobs\` is Laravel's own, and keeps them.

## Shared hosting (no shell)

Build locally (scaffold + \`camis build\` + \`composer install\`), upload the whole app
directory, and point the document root at \`public/\` (or see Document root at the app directory). camis
writes \`public/.htaccess\` for Apache: Laravel's own rules, and refusals so that Apache runs no
script but \`index.php\` (not \`/uploads/x.php\`, nor \`/uploads/x.php/a.png\`), serves no dot-file
but \`.well-known/\`, serves only the kinds of file the app ships, and serves every upload the
upload API stores as one fixed type: an image, a video or a sound in the page, anything else
(a document, data, an SVG a deployment allowed) as a download. A folder under \`uploads/\` or
\`storage/\` answers 404, never with an index file in it, as does any other folder holding an
\`index.php\` (a folder whose index file is a page, such as \`docs/index.html\`, is still served).
No file Apache serves but the front controller (the \`index.php\` at the site's root, or beside the
app's \`artisan\` for an app in a folder of a site) reaches a handler (\`SetHandler
default-handler\`), any other \`index.php\` gets the security headers of a file Apache serves, and
type maps, image maps and
send-as-is files (\`.var\`, \`.map\`, \`.asis\`) are refused by name, so source maps are not
served. The upload API refuses exactly the names Apache would run. It needs what Laravel's own needs: \`AllowOverride All\`, or \`FileInfo\`
and \`Options=Indexes,MultiViews\`. Rules of your own belong in the server's configuration: a
\`protected/public/.htaccess\` replaces camis's whole file, which \`camis build\` warns of. ${offlineStep(layout)}

${documentRootSection}## Regeneration

Generated files are overwritten on every \`camis build\`; hand-written code belongs in the
protected seams only (\`app/Hooks/*.php\` implementations and other seed-mode files).

## AI fields

If the IR declares AI fields, \`app/Ai/Provider.php\` is a stub that returns placeholder
text — replace it before production use.
`,
});
