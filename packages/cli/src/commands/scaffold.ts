import { isAbsolute, dirname, join, resolve } from "node:path";
import type { GenerationResult, StorageLayout } from "@camis/adapter-kernel";
import type { Io } from "../io";
import { shellQuoted } from "../shell-quoted";
import { fixPublishedMigrations } from "./published-migrations";
import {
  DEFAULT_FILAMENT,
  DEFAULT_LARAVEL,
  neededPackages,
  readScaffoldLock,
  writeScaffoldLock,
  type ScaffoldLock,
  type ScaffoldVersions,
} from "./scaffold-versions";

const STOCK_TRAIT_USE = "use HasFactory, Notifiable;";
const ROLES_ONLY_TRAIT_USE = "use HasFactory, Notifiable, \\Spatie\\Permission\\Traits\\HasRoles;";
const TOKENS_TRAIT_USE =
  "use HasFactory, Notifiable, \\Spatie\\Permission\\Traits\\HasRoles, \\Laravel\\Sanctum\\HasApiTokens;";
// Every patched form starts so, the one from before admin accounts were separate (which goes on
// with the AdminAccess trait) included.
const PATCHED_TRAITS = TOKENS_TRAIT_USE.slice(0, -1);

/**
 * Add Spatie's HasRoles and Sanctum's HasApiTokens to the Laravel User model: the API's users hold
 * the IR's roles and Sanctum tokens; and keep its timestamps to the millisecond in a Strapi API
 * style app, as Strapi keeps its users'. Idempotent. The User is not a Filament user: the admin's
 * accounts are the generated AdminUser, apart from the API's users, as Strapi keeps them.
 *
 * Handles the stock form and the roles-only one the non-strapi boot path left (HasRoles but no
 * HasApiTokens, which would leave an app that cannot issue Sanctum tokens). A model patched before
 * admin accounts were separate (with AdminAccess and FilamentUser) keeps its traits: the trait is
 * still generated, and lets no User into the admin. A source matching none is returned unchanged;
 * the caller treats that as a failure rather than reporting a patch that never happened.
 */
export const patchUserModel = (source: string): string => {
  const from = [ROLES_ONLY_TRAIT_USE, STOCK_TRAIT_USE].find((form) => source.includes(form));
  const traits =
    source.includes(PATCHED_TRAITS) || from === undefined
      ? source
      : source.replace(from, TOKENS_TRAIT_USE);
  return patchUserDateFormat(traits);
};

// The concern exists only in a Strapi API style app, whose migration widens the users table's
// timestamps; any other app keeps Laravel's own format.
const USER_DATE_FORMAT = `
    /** Strapi keeps a user's timestamps to the millisecond, as a Strapi API style app does. */
    public function getDateFormat(): string
    {
        return trait_exists(\\App\\Models\\Concerns\\HasMillisecondTimestamps::class) ? 'Y-m-d H:i:s.v' : parent::getDateFormat();
    }
`;

/** Strapi's millisecond timestamps on a User model patched with the traits, after their line. */
const patchUserDateFormat = (source: string): string => {
  if (source.includes("function getDateFormat(")) return source;
  const start = source.indexOf(PATCHED_TRAITS);
  if (start === -1) return source;
  const end = source.indexOf(";\n", start) + 2;
  return source.slice(0, end) + USER_DATE_FORMAT + source.slice(end);
};

/** Whether the User model carries HasRoles and HasApiTokens. */
export const isPatchedUserModel = (source: string): boolean => source.includes(PATCHED_TRAITS);

const STOCK_PANEL_LOGIN = "            ->login()\n";
const STOCK_PANEL_PATH = "->path('admin')";
// Strapi's config/admin url, imported as CAMIS_ADMIN_PATH; an app without the config keeps /admin.
const CONFIGURED_PANEL_PATH = "->path(config('camis-admin.path', 'admin'))";
const ADMIN_GUARD = "->authGuard('admin')";

const ADMIN_LOCALE = "AdminLocale::class";
// Guarded: an app on Strapi's own storage layout has no admin accounts, so camis emits neither.
const PROFILE_AND_LOCALE =
  "            ->profile(class_exists(\\App\\Filament\\Pages\\AdminProfile::class) ? \\App\\Filament\\Pages\\AdminProfile::class : null, isSimple: false)\n" +
  "            ->middleware(class_exists(\\App\\Http\\Middleware\\AdminLocale::class) ? [\\App\\Http\\Middleware\\AdminLocale::class] : [], isPersistent: true)\n";

// Any indent, line ending (Laravel writes PHP_EOL), leading backslash or trailing comma.
const PANEL_PROVIDER_ENTRY =
  /^([ \t]*)(\\?App\\Providers\\Filament\\AdminPanelProvider::class)[ \t]*,?[ \t]*(\r?\n)/m;
// Guarded: an app on Strapi's own storage layout has no admin accounts, so camis emits no provider.
export const AUTH_PROVIDER_ENTRY =
  "...(class_exists(\\App\\Providers\\CamisAuthServiceProvider::class) ? [\\App\\Providers\\CamisAuthServiceProvider::class] : []),";

/**
 * Register camis's auth service provider in bootstrap/providers.php, after the admin panel's: it
 * puts the admin guard's accounts behind camis's user provider, whose sign-in checks one hash
 * whatever the email finds. Idempotent. A source without the panel provider's entry is returned
 * unchanged; the caller treats that as a failure.
 */
export const patchBootstrapProviders = (source: string): string =>
  source.includes("CamisAuthServiceProvider")
    ? source
    : source.replace(
        PANEL_PROVIDER_ENTRY,
        (_entry, indent: string, panel: string, lineEnding: string) =>
          `${indent}${panel},${lineEnding}${indent}${AUTH_PROVIDER_ENTRY}${lineEnding}`,
      );

const AUTH_SERVICE_PROVIDER_PATH = "app/Providers/CamisAuthServiceProvider.php";

/**
 * Warn when a build emits camis's auth service provider but the app's bootstrap/providers.php no
 * longer lists it: Laravel's make:provider and Filament's make:filament-panel rewrite that file from
 * its evaluated array, dropping the scaffold's guarded entry before a first build, and the panel then
 * quietly signs in through Laravel's own provider, and nothing watches the accounts. Quiet before the app is scaffolded.
 */
export const warnUnlistedAuthProvider = async (
  io: Io,
  result: GenerationResult,
  appDir: string,
): Promise<void> => {
  if (!result.files.some((f) => f.path === AUTH_SERVICE_PROVIDER_PATH)) return;
  const providersPath = join(appDir, "bootstrap/providers.php");
  const providers = await io.readFile(providersPath).catch(() => undefined);
  if (providers === undefined || providers.includes("CamisAuthServiceProvider")) return;
  io.out(
    `⚠ filament: ${providersPath} does not list CamisAuthServiceProvider, so the admin panel signs in through Laravel's own user provider (one hash check per sign-in is lost), hooks on the built-in User do not run, and a change of password or address saved by the project's own code ends no session. Add this line to its array, after the admin panel's provider:\n    ${AUTH_PROVIDER_ENTRY}`,
  );
};

/**
 * Sign the admin panel in on the generated `admin` guard, whose accounts are AdminUser rows apart
 * from the API's users, and give it the admin's profile page and interface language (Strapi's
 * preferedLanguage). Idempotent, and completes a panel an earlier camis patched. A source without
 * the stock `->login()` line is returned unchanged; the caller treats that as a failure rather than
 * reporting a patch that never happened.
 */
export const patchAdminPanelProvider = (source: string): string => {
  const guarded = source.includes(ADMIN_GUARD)
    ? source
    : source.replace(STOCK_PANEL_LOGIN, `${STOCK_PANEL_LOGIN}            ${ADMIN_GUARD}\n`);
  const guardLine = `            ${ADMIN_GUARD}\n`;
  const completed =
    guarded.includes(ADMIN_LOCALE) || !guarded.includes(guardLine)
      ? guarded
      : guarded.replace(guardLine, `${guardLine}${PROFILE_AND_LOCALE}`);
  return completed.replace(STOCK_PANEL_PATH, CONFIGURED_PANEL_PATH);
};

const STOCK_ROUTING_CONSOLE = "commands: __DIR__.'/../routes/console.php',";
const ROUTING_WITH_API = `api: __DIR__.'/../routes/api.php',\n        ${STOCK_ROUTING_CONSOLE}`;

/**
 * Register `routes/api.php` in Laravel 12's bootstrap/app.php. Idempotent.
 *
 * The stock skeleton routes only `web` and `console`; on the Laravel layout `php artisan
 * install:api` adds the API entry, but that command also installs Sanctum, which the Strapi
 * storage layout must not have. This is the same edit install:api makes, without the package.
 * A source matching neither form is returned unchanged; the caller treats that as a failure
 * rather than reporting a patch that never happened.
 */
export const patchBootstrapApp = (source: string): string => {
  if (source.includes("routes/api.php")) return source;
  return source.replace(STOCK_ROUTING_CONSOLE, ROUTING_WITH_API);
};

const STOCK_WITH_MIDDLEWARE = `->withMiddleware(function (Middleware $middleware): void {
        //
    })`;
const STRAPI_ERRORS_FIRST = `->withMiddleware(function (Middleware $middleware): void {
        // camis: the Strapi error envelope must wrap every API route, ahead of auth and throttling.
        if (class_exists(\\App\\Http\\Middleware\\StrapiErrors::class)) {
            $middleware->prependToGroup('api', \\App\\Http\\Middleware\\StrapiErrors::class);
            // A body refused as not JSON must take no throttle turn: Laravel sorts its throttle first.
            $middleware->prependToPriorityList(\\Illuminate\\Routing\\Middleware\\ThrottleRequests::class, \\App\\Http\\Middleware\\StrapiJsonBody::class);
            // Strapi stores a string as sent, spaces and empty ones included.
            $strapiRoutes = fn (\\Illuminate\\Http\\Request $request): bool => $request->is('api', 'api/*', 'graphql');
            $middleware->trimStrings(except: [$strapiRoutes]);
            $middleware->convertEmptyStringsToNull(except: [$strapiRoutes]);
        }
    })`;

/**
 * Prepend the generated StrapiErrors middleware to the `api` group in bootstrap/app.php.
 * Idempotent.
 *
 * routes/api.php does the same at load time, but `php artisan route:cache` (which every shared
 * host deploy should run) stops Laravel loading route files, so that call is lost and Authenticate
 * then runs before the envelope, 500ing on the missing `login` route. bootstrap/app.php runs on
 * every request. The class_exists guard keeps a laravel-API-style app, which has no StrapiErrors,
 * booting. A source not matching the stock skeleton is returned unchanged; the caller fails loudly.
 */
export const patchBootstrapMiddleware = (source: string): string => {
  if (source.includes("StrapiErrors::class")) return source;
  return source.replace(STOCK_WITH_MIDDLEWARE, STRAPI_ERRORS_FIRST);
};

// The end of the StrapiErrors block patchBootstrapMiddleware writes, in every form it has had.
const STRAPI_MIDDLEWARE_END =
  "            $middleware->convertEmptyStringsToNull(except: [$strapiRoutes]);\n        }\n";
export const ENDPOINT_CORS_SKIP = `        // camis: an endpoint that answers browsers on any origin itself (crossOrigin) is left alone by the app's CORS.
        if (class_exists(\\App\\Http\\Middleware\\StrapiEndpointCors::class)) {
            \\Illuminate\\Http\\Middleware\\HandleCors::skipWhen(\\App\\Http\\Middleware\\StrapiEndpointCors::answers(...));
        }
`;

/**
 * Leave Laravel's global HandleCors off the requests an IR endpoint answers browsers for itself
 * (StrapiEndpointCors): HandleCors runs before routing, so it would answer that endpoint's preflight
 * with the app's settings and add its own headers to its answers. Its skip callbacks are static, so
 * they are registered from bootstrap/app.php, which runs on every request, cached or not; the
 * class_exists guard keeps an app without such an endpoint as it was. Idempotent. A source without
 * camis's middleware block is returned unchanged; the caller treats that as a failure.
 */
export const patchBootstrapEndpointCors = (source: string): string =>
  source.includes("StrapiEndpointCors")
    ? source
    : source.replace(STRAPI_MIDDLEWARE_END, () => `${STRAPI_MIDDLEWARE_END}${ENDPOINT_CORS_SKIP}`);

export const HTTP_SECURITY_LINES = `        // camis: the security headers on every API answer, outside the error envelope so its answers
        // get them too, and CAMIS_FORCE_HTTPS on every request, after TrustProxies has read the proxy.
        if (class_exists(\\App\\Http\\Middleware\\CamisSecurityHeaders::class)) {
            $middleware->prependToGroup('api', \\App\\Http\\Middleware\\CamisSecurityHeaders::class);
            $middleware->append(\\App\\Http\\Middleware\\CamisForceHttps::class);
        }
`;

/**
 * Send the generated security headers on every route of the api group (CamisSecurityHeaders) and
 * check CAMIS_FORCE_HTTPS on every request (CamisForceHttps). Both are registered from
 * bootstrap/app.php, which runs on every request whether routes are cached or not; the class_exists
 * guard keeps an app generated without them booting. Idempotent. A source without camis's
 * middleware block is returned unchanged; the caller treats that as a failure.
 */
export const patchBootstrapHttpSecurity = (source: string): string =>
  source.includes("CamisSecurityHeaders")
    ? source
    : source.replace(STRAPI_MIDDLEWARE_END, () => `${STRAPI_MIDDLEWARE_END}${HTTP_SECURITY_LINES}`);

const SECURITY_HEADERS_PATH = "app/Http/Middleware/CamisSecurityHeaders.php";

/**
 * Warn when a build emits the security headers but the app's bootstrap/app.php, scaffolded before
 * they existed, does not register them: its API answers then carry none, and CAMIS_FORCE_HTTPS does
 * nothing. Quiet before the app is scaffolded.
 */
export const warnUnpatchedHttpSecurity = async (
  io: Io,
  result: GenerationResult,
  appDir: string,
): Promise<void> => {
  if (!result.files.some((f) => f.path === SECURITY_HEADERS_PATH)) return;
  const bootstrapPath = join(appDir, "bootstrap/app.php");
  const bootstrap = await io.readFile(bootstrapPath).catch(() => undefined);
  if (bootstrap === undefined || bootstrap.includes("CamisSecurityHeaders")) return;
  io.out(
    `⚠ filament: ${bootstrapPath} does not send the security headers or check CAMIS_FORCE_HTTPS, so API answers carry none and plain http is served. Add these lines inside ->withMiddleware(...):\n${HTTP_SECURITY_LINES}`,
  );
};

const CONFIGURE = "return Application::configure(";
const CREATE = "->create();";
export const EARLY_LINES = `// camis: before any provider registers, debug is off outside a development environment and every
// answer gets the security headers, Laravel's own and its failures' included.
if (class_exists(\\App\\Support\\CamisBootstrap::class)) {
    \\App\\Support\\CamisBootstrap::register($app);
}
`;

const occursOnce = (source: string, anchor: string): boolean =>
  source.indexOf(anchor) !== -1 && source.indexOf(anchor) === source.lastIndexOf(anchor);

/**
 * Hand the app to CamisBootstrap as bootstrap/app.php makes it, before any provider registers: it
 * turns debug off outside a development environment once the configuration is read, and listens for
 * every answer to give it the security headers. Laravel's ApplicationBuilder has no hook that early,
 * so the app is kept in `$app`, handed over, and returned. The class_exists guard keeps an app
 * generated without it booting. Idempotent. A source without exactly one
 * `return Application::configure(` and one `->create();` is returned unchanged; the caller treats
 * that as a failure.
 */
export const patchBootstrapEarly = (source: string): string => {
  if (source.includes("CamisBootstrap")) return source;
  if (!occursOnce(source, CONFIGURE) || !occursOnce(source, CREATE)) return source;
  return source
    .replace(CONFIGURE, "$app = Application::configure(")
    .replace(CREATE, () => `${CREATE}\n\n${EARLY_LINES}\nreturn $app;`);
};

const EARLY_PATH = "app/Support/CamisBootstrap.php";

/**
 * Warn when a build emits CamisBootstrap but the app's bootstrap/app.php, scaffolded before it
 * existed, does not hand it the app: debug then follows APP_DEBUG in production, and only API
 * answers carry the security headers. Quiet before the app is scaffolded.
 */
export const warnUnpatchedEarly = async (
  io: Io,
  result: GenerationResult,
  appDir: string,
): Promise<void> => {
  if (!result.files.some((f) => f.path === EARLY_PATH)) return;
  const bootstrapPath = join(appDir, "bootstrap/app.php");
  const bootstrap = await io.readFile(bootstrapPath).catch(() => undefined);
  if (bootstrap === undefined || bootstrap.includes("CamisBootstrap")) return;
  io.out(
    `⚠ filament: ${bootstrapPath} does not hand the app to CamisBootstrap, so debug follows APP_DEBUG in production and only API answers carry the security headers. Change its \`return Application::configure(\` to \`$app = Application::configure(\` and add after \`->create();\`:\n${EARLY_LINES}return $app;`,
  );
};

const ENDPOINT_CORS_PATH = "app/Http/Middleware/StrapiEndpointCors.php";

/**
 * Warn when a build emits StrapiEndpointCors but the app's bootstrap/app.php, scaffolded before it
 * existed, does not leave Laravel's CORS off its routes: their preflights are then answered with the
 * app's CORS settings. Quiet before the app is scaffolded.
 */
export const warnUnpatchedEndpointCors = async (
  io: Io,
  result: GenerationResult,
  appDir: string,
): Promise<void> => {
  if (!result.files.some((f) => f.path === ENDPOINT_CORS_PATH)) return;
  const bootstrapPath = join(appDir, "bootstrap/app.php");
  const bootstrap = await io.readFile(bootstrapPath).catch(() => undefined);
  if (bootstrap === undefined || bootstrap.includes("StrapiEndpointCors")) return;
  io.out(
    `⚠ filament: ${bootstrapPath} does not leave Laravel's CORS off the endpoints that answer browsers themselves (crossOrigin), so their preflights get the app's CORS answer. Add these lines inside ->withMiddleware(...):\n${ENDPOINT_CORS_SKIP}`,
  );
};

/**
 * The .env with APP_NAME set to `name`: Filament's panel brand, the page title and mail's sender
 * name all read it, and the skeleton's is "Laravel". Double quotes, with what phpdotenv would
 * expand escaped, hold any name a bare value cannot.
 */
export const setAppName = (env: string, name: string): string => {
  const value = /^[A-Za-z0-9_.-]+$/.test(name)
    ? name
    : `"${name.replace(/[\\"$]/g, (character) => `\\${character}`)}"`;
  const assignment = `APP_NAME=${value}`;
  return /^APP_NAME=.*$/m.test(env)
    ? env.replace(/^APP_NAME=.*$/m, () => assignment)
    : `${assignment}\n${env}`;
};

const nameApp = async (appDir: string, io: Io, name: string): Promise<void> => {
  const named: string[] = [];
  for (const file of [".env", ".env.example"]) {
    const path = join(appDir, file);
    let source: string;
    try {
      source = await io.readFile(path);
    } catch {
      continue;
    }
    await io.writeFile(path, setAppName(source, name));
    named.push(file);
  }
  if (named.length > 0) io.out(`✓ named the app ${name} in ${named.join(" and ")}`);
};

const STOCK_WITH_EXCEPTIONS = `->withExceptions(function (Exceptions $exceptions): void {
        //
    })`;
const SENTRY_HANDLES = `->withExceptions(function (Exceptions $exceptions): void {
        // camis: report to Sentry, as Strapi's sentry plugin did, once sentry/sentry-laravel is installed.
        if (class_exists(\\Sentry\\Laravel\\Integration::class)) {
            \\Sentry\\Laravel\\Integration::handles($exceptions);
        }
    })`;

/**
 * Hand the app's exceptions to Sentry's Laravel SDK, which a project migrated from Strapi's sentry
 * plugin installs (deployment.env names it). Idempotent. The class_exists guard keeps an app
 * without the SDK booting. A source not matching the stock skeleton is returned unchanged; the
 * caller fails loudly.
 */
export const patchBootstrapExceptions = (source: string): string => {
  if (source.includes("Integration::handles(")) return source;
  return source.replace(STOCK_WITH_EXCEPTIONS, SENTRY_HANDLES);
};

const STOCK_HEALTH = "        health: '/up',\n";
const THEN_OPEN = "        then: function (): void {\n";
const loadRoutes = (file: string): string =>
  `            if (is_file(__DIR__.'/../routes/${file}')) {
                \\Illuminate\\Support\\Facades\\Route::middleware('api')->group(__DIR__.'/../routes/${file}');
            }
`;

/**
 * Load a generated route file from withRouting's `then`, in the api middleware group, opening the
 * callback beside the stock `health` entry if no earlier patch has. Registering it there keeps it
 * in `php artisan route:cache`; the is_file guard keeps a project generated without it booting. A
 * source with neither is returned unchanged; the caller fails loudly.
 */
const patchBootstrapRoutes = (source: string, file: string): string => {
  if (source.includes(`routes/${file}`)) return source;
  if (source.includes(THEN_OPEN)) return source.replace(THEN_OPEN, THEN_OPEN + loadRoutes(file));
  return source.replace(
    STOCK_HEALTH,
    `${STOCK_HEALTH}        // camis: Strapi's routes beside /api rather than under it.\n${THEN_OPEN}${loadRoutes(file)}        },\n`,
  );
};

/** Strapi serves GraphQL at /graphql, outside the /api prefix every routes/api.php route takes. */
export const patchBootstrapGraphql = (source: string): string =>
  patchBootstrapRoutes(source, "graphql.php");

/** Strapi's transfer runner is /admin/transfer/runner/*, outside /api too. */
export const patchBootstrapTransfer = (source: string): string =>
  patchBootstrapRoutes(source, "transfer.php");

const LOAD_SCHEDULE = `
// camis: the IR's schedules, generated into routes/schedule.php when it declares any.
if (is_file(__DIR__.'/schedule.php')) {
    require __DIR__.'/schedule.php';
}
`;

/**
 * Load the generated routes/schedule.php from routes/console.php, where Laravel 12 defines its
 * schedule. Idempotent. The is_file guard keeps a project generated without schedules booting.
 */
export const patchConsoleRoutes = (source: string): string =>
  source.includes("/schedule.php'") ? source : source + LOAD_SCHEDULE;

const patchConsole = async (appDir: string, io: Io): Promise<void> => {
  const consolePath = join(appDir, "routes/console.php");
  let source = "<?php\n";
  try {
    source = await io.readFile(consolePath);
  } catch {
    // An app without the stock file gets one that does only this.
  }
  await io.writeFile(consolePath, patchConsoleRoutes(source));
  io.out("✓ patched routes/console.php to load routes/schedule.php");
};

export type BootstrapPatch = { ok: true; source: string } | { ok: false; error: string };

/** A patch, the text that shows it applied, and what to say when it did not. */
type BootstrapStep = readonly [apply: (source: string) => string, applied: string, error: string];

/**
 * Every patch camis scaffold makes to bootstrap/app.php, in order: the api routes entry on the
 * Strapi storage layout (which skips `install:api`), StrapiErrors first on the api group, the
 * endpoint CORS skip, the security headers, CamisBootstrap before any provider registers, Sentry,
 * and the transfer and (when asked) GraphQL routes. Idempotent. A hand-written scaffold (CI's jobs)
 * calls this rather than a list of its own, so none misses one. A patch that does not apply is named,
 * and no part-patched source is returned.
 */
export const patchBootstrapForCamis = (
  source: string,
  options: { storage: StorageLayout; graphql: boolean },
): BootstrapPatch => {
  const steps: readonly BootstrapStep[] = [
    ...(options.storage === "strapi"
      ? [
          [
            patchBootstrapApp,
            "routes/api.php",
            "no recognised `commands: …/routes/console.php` routing line",
          ] satisfies BootstrapStep,
        ]
      : []),
    [
      patchBootstrapMiddleware,
      "StrapiErrors::class",
      "`->withMiddleware(...)` is not the stock Laravel 12 form",
    ],
    [
      patchBootstrapEndpointCors,
      "StrapiEndpointCors",
      "camis's middleware block is not the form it wrote",
    ],
    [
      patchBootstrapHttpSecurity,
      "CamisSecurityHeaders",
      "camis's middleware block is not the form it wrote",
    ],
    [
      patchBootstrapEarly,
      "CamisBootstrap",
      "no single `return Application::configure(` … `->create();`",
    ],
    [
      patchBootstrapExceptions,
      "Integration::handles(",
      "`->withExceptions(...)` is not the stock Laravel 12 form",
    ],
    [patchBootstrapTransfer, "routes/transfer.php", "no stock `health: '/up',` routing line"],
    ...(options.graphql
      ? [
          [
            patchBootstrapGraphql,
            "routes/graphql.php",
            "no stock `health: '/up',` routing line",
          ] satisfies BootstrapStep,
        ]
      : []),
  ];
  let patched = source;
  for (const [apply, applied, error] of steps) {
    patched = apply(patched);
    if (!patched.includes(applied)) return { ok: false, error };
  }
  return { ok: true, source: patched };
};

/** One read and one write of bootstrap/app.php, with every patch patchBootstrapForCamis makes. */
const patchBootstrap = async (
  appDir: string,
  io: Io,
  storage: StorageLayout,
  graphql: boolean,
): Promise<boolean> => {
  const bootstrapPath = join(appDir, "bootstrap/app.php");
  try {
    const result = patchBootstrapForCamis(await io.readFile(bootstrapPath), { storage, graphql });
    if (!result.ok) {
      io.out(`✗ could not patch bootstrap/app.php: ${result.error}`);
      return false;
    }
    await io.writeFile(bootstrapPath, result.source);
    if (storage === "strapi") io.out("✓ patched bootstrap/app.php to route routes/api.php");
    if (graphql) io.out("✓ patched bootstrap/app.php to route routes/graphql.php");
    io.out("✓ patched bootstrap/app.php to route routes/transfer.php");
    io.out("✓ patched bootstrap/app.php to run StrapiErrors first on API routes");
    io.out(
      "✓ patched bootstrap/app.php to leave Laravel's CORS off endpoints that answer browsers themselves",
    );
    io.out(
      "✓ patched bootstrap/app.php to send the security headers on API answers and check CAMIS_FORCE_HTTPS",
    );
    io.out(
      "✓ patched bootstrap/app.php to turn debug off outside development and send the security headers on every answer, before any provider registers",
    );
    io.out("✓ patched bootstrap/app.php to report errors to Sentry once its SDK is installed");
    return true;
  } catch (e) {
    io.out(`✗ cannot patch ${bootstrapPath}: ${(e as Error).message}`);
    return false;
  }
};

type ScaffoldStep =
  | { cmd: string; args: string[]; cwd: string }
  /** Writes the lock and its composer.json into the app (a locked scaffold only). */
  | { lock: ScaffoldLock };

const composerInstall = (appDir: string): ScaffoldStep => ({
  cmd: "composer",
  args: ["install", "--no-interaction"],
  cwd: appDir,
});

const createProject = (parentDir: string, createArg: string, laravel: string): ScaffoldStep => ({
  cmd: "composer",
  args: ["create-project", `laravel/laravel:${laravel}`, createArg, "--no-interaction"],
  cwd: parentDir,
});

/**
 * The exact sequence proven by the adapter-filament boot CI workflow. With a lock, the packages it
 * names are installed rather than required, and the lock is put back after the artisan steps
 * (install:api requires Sanctum itself, which could move it), so the app holds exactly its versions.
 */
const steps = (
  appDir: string,
  parentDir: string,
  createArg: string,
  versions: Required<ScaffoldVersions>,
  graphql: boolean,
  lock: ScaffoldLock | undefined,
): ScaffoldStep[] => {
  const require = (...packages: string[]): ScaffoldStep[] =>
    lock === undefined
      ? [{ cmd: "composer", args: ["require", ...packages, "--no-interaction"], cwd: appDir }]
      : [];
  return [
    createProject(parentDir, createArg, versions.laravel),
    ...(lock === undefined ? [] : [{ lock }, composerInstall(appDir)]),
    ...require(`filament/filament:${versions.filament}`),
    {
      cmd: "php",
      args: ["artisan", "filament:install", "--panels", "--no-interaction"],
      cwd: appDir,
    },
    {
      cmd: "php",
      // Left alone it runs the migrations: for nothing, on the database in memory.
      args: ["artisan", "install:api", "--without-migration-prompt", "--no-interaction"],
      cwd: appDir,
    },
    ...require("spatie/laravel-permission"),
    {
      cmd: "php",
      args: [
        "artisan",
        "vendor:publish",
        "--provider=Spatie\\Permission\\PermissionServiceProvider",
        "--no-interaction",
      ],
      cwd: appDir,
    },
    ...(graphql ? require("webonyx/graphql-php:^15.19") : []),
    ...(lock === undefined ? [] : [{ lock }, composerInstall(appDir)]),
  ];
};

// The lean host for the Strapi storage layout: no Filament, no Spatie, no `install:api`, no
// User model patch — the app runs atop a database Strapi already owns and authenticates with
// its own JWT guard instead of Sanctum.
const strapiSteps = (
  appDir: string,
  parentDir: string,
  createArg: string,
  versions: Required<ScaffoldVersions>,
  graphql: boolean,
  lock: ScaffoldLock | undefined,
): ScaffoldStep[] => [
  createProject(parentDir, createArg, versions.laravel),
  ...(lock === undefined
    ? [
        {
          cmd: "composer",
          args: ["require", "firebase/php-jwt", "visus/cuid2", "--no-interaction"],
          cwd: appDir,
        },
        ...(graphql
          ? [
              {
                cmd: "composer",
                args: ["require", "webonyx/graphql-php:^15.19", "--no-interaction"],
                cwd: appDir,
              },
            ]
          : []),
      ]
    : [{ lock }, composerInstall(appDir)]),
];

/**
 * How to scaffold the same versions again: the lock holds the packages, not the Laravel skeleton
 * (the project composer create-project made), whose version is named too unless it was exact.
 */
const reproduceHint = (dir: string, laravel: string): string => {
  const lock = join(dir, "composer.lock");
  return /^\d+\.\d+\.\d+$/.test(laravel)
    ? `  keep ${lock}: camis scaffold filament <dir> --laravel ${laravel} --lock ${lock} installs the same versions again`
    : `  keep ${lock} and the Laravel skeleton's version (composer create-project took the newest of ${laravel}): camis scaffold filament <dir> --laravel <that exact version> --lock ${lock} installs the same versions again`;
};

/**
 * What the scaffold's commands are given for a database, whatever this environment names: one in
 * memory. composer create-project ends with the skeleton's own `artisan migrate`, which would make
 * Laravel's tables in the database of a deployment that has its variables set, or in Strapi's. Its
 * other scripts (the .env, the key, the package discovery) need none.
 */
const NO_DATABASE = { DB_CONNECTION: "sqlite", DB_DATABASE: ":memory:", DB_URL: "" };

export const MIGRATIONS_DIRECTORY = "database/migrations";
const CACHE_MIGRATION = "0001_01_01_000001_create_cache_table.php";

/** The migrations the Laravel skeleton comes with. */
export const STOCK_MIGRATIONS: readonly string[] = [
  "0001_01_01_000000_create_users_table.php",
  CACHE_MIGRATION,
  "0001_01_01_000002_create_jobs_table.php",
];

/** Runs one migration of the app, and no other. */
export const migrateFileArgs = (file: string): string[] => [
  "artisan",
  "migrate",
  "--force",
  `--path=${MIGRATIONS_DIRECTORY}/${file}`,
];

/**
 * What migrates an app's database. Strapi owns its own schema: the app adds Laravel's cache tables
 * to it alone, which the throttles and locks need with Laravel's default CACHE_STORE. `--force`, as
 * it asks first in production.
 */
export const migrateArgs = (storage: StorageLayout): string[] =>
  storage === "strapi" ? migrateFileArgs(CACHE_MIGRATION) : ["artisan", "migrate"];

export const scaffoldCommand = async (
  target: string,
  dir: string,
  io: Io,
  options?: {
    storage?: StorageLayout;
    graphql?: boolean;
    appName?: string;
    versions?: ScaffoldVersions;
    /** A composer.lock (its composer.json beside it) whose exact versions the app is installed at. */
    lock?: string;
  },
): Promise<number> => {
  if (target !== "filament") {
    io.out(`✗ "${target}" has no scaffold; only the filament target needs a host app`);
    return 1;
  }
  const storage = options?.storage ?? "laravel";
  const appDir = isAbsolute(dir) ? dir : resolve(io.cwd, dir);
  try {
    await io.readFile(join(appDir, "composer.json"));
    io.out(`✗ ${dir} already contains a composer project; refusing to scaffold over it`);
    return 1;
  } catch {
    // no composer.json → safe to scaffold
  }

  const graphql = options?.graphql === true;
  if (options?.lock !== undefined && options.versions?.filament !== undefined) {
    io.out("✗ scaffold takes --filament or --lock, not both: the lock decides Filament's version");
    return 1;
  }
  if (storage === "strapi" && options?.versions?.filament !== undefined) {
    io.out(
      `⚠ --filament ${options.versions.filament} is not used: the Strapi storage layout installs no Filament`,
    );
  }
  const lock =
    options?.lock === undefined
      ? undefined
      : await readScaffoldLock(io, options.lock, neededPackages(storage, graphql));
  if (options?.lock !== undefined && lock === undefined) return 1;
  const versions = {
    laravel: options?.versions?.laravel ?? DEFAULT_LARAVEL,
    filament: options?.versions?.filament ?? DEFAULT_FILAMENT,
  };
  const stepList =
    storage === "strapi"
      ? strapiSteps(appDir, dirname(appDir), appDir, versions, graphql, lock)
      : steps(appDir, dirname(appDir), appDir, versions, graphql, lock);

  // composer create-project runs in the parent, which `camis new` has not created yet.
  await io.makeDir(dirname(appDir));
  for (const step of stepList) {
    if ("lock" in step) {
      await writeScaffoldLock(io, appDir, step.lock);
      continue;
    }
    io.out(`→ ${step.cmd} ${step.args.join(" ")}`);
    const code = await io.exec(step.cmd, step.args, step.cwd, NO_DATABASE);
    if (code !== 0) {
      io.out(`✗ ${step.cmd} ${step.args.join(" ")} exited ${code}`);
      return 1;
    }
  }

  if (lock !== undefined) io.out(`✓ installed the packages ${lock.lockPath} names`);
  if (!(await patchBootstrap(appDir, io, storage, graphql))) return 1;
  await patchConsole(appDir, io);
  if (options?.appName !== undefined) await nameApp(appDir, io, options.appName);

  const next = (after = ""): void =>
    io.out(
      `  next: point a filament target's "out" at ${dir}${after} and run: camis build && (cd ${shellQuoted(dir)} && php ${migrateArgs(storage).join(" ")})`,
    );
  if (storage === "strapi") {
    io.out(`✓ scaffolded Laravel 12 (Strapi storage) at ${dir}`);
    next(" and its .env at Strapi's database,");
    io.out(reproduceHint(dir, versions.laravel));
    return 0;
  }

  const wrong = await fixPublishedMigrations(appDir, io);
  if (wrong !== undefined) {
    io.out(`✗ ${wrong}`);
    return 1;
  }
  io.out("✓ gave the published migrations names that stay the same from one scaffold to the next");

  const userModelPath = join(appDir, "app/Models/User.php");
  try {
    const source = await io.readFile(userModelPath);
    const patched = patchUserModel(source);
    if (!isPatchedUserModel(patched)) {
      io.out(
        "✗ could not patch app/Models/User.php: no recognised `use HasFactory, Notifiable…` trait line or `class User extends Authenticatable`",
      );
      return 1;
    }
    await io.writeFile(userModelPath, patched);
    io.out("✓ patched app/Models/User.php with Spatie HasRoles and Sanctum HasApiTokens");
  } catch (e) {
    io.out(`✗ cannot patch ${userModelPath}: ${(e as Error).message}`);
    return 1;
  }

  const panelPath = join(appDir, "app/Providers/Filament/AdminPanelProvider.php");
  try {
    const patched = patchAdminPanelProvider(await io.readFile(panelPath));
    if (!patched.includes(ADMIN_GUARD)) {
      io.out("✗ could not patch the admin panel provider: no stock `->login()` line");
      return 1;
    }
    await io.writeFile(panelPath, patched);
    io.out("✓ patched the admin panel to sign in on the admin guard (admin accounts)");
  } catch (e) {
    io.out(`✗ cannot patch ${panelPath}: ${(e as Error).message}`);
    return 1;
  }

  const providersPath = join(appDir, "bootstrap/providers.php");
  try {
    const patched = patchBootstrapProviders(await io.readFile(providersPath));
    if (!patched.includes("CamisAuthServiceProvider")) {
      io.out("✗ could not patch bootstrap/providers.php: no admin panel provider entry");
      return 1;
    }
    await io.writeFile(providersPath, patched);
    io.out(
      "✓ registered camis's admin sign-in (one hash check per sign-in) in bootstrap/providers.php",
    );
  } catch (e) {
    io.out(`✗ cannot patch ${providersPath}: ${(e as Error).message}`);
    return 1;
  }

  io.out(`✓ scaffolded Laravel 12 + Filament v5 + Spatie at ${dir}`);
  next();
  io.out(reproduceHint(dir, versions.laravel));
  return 0;
};
