import { basename, dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { NOTHING_MIRRORED } from "../io";
import type { Io } from "../io";
import {
  patchBootstrapApp,
  patchBootstrapEarly,
  patchBootstrapForCamis,
  patchBootstrapGraphql,
  patchBootstrapExceptions,
  patchBootstrapEndpointCors,
  patchBootstrapHttpSecurity,
  patchBootstrapMiddleware,
  patchBootstrapTransfer,
  patchConsoleRoutes,
  isPatchedUserModel,
  patchAdminPanelProvider,
  patchBootstrapProviders,
  patchUserModel,
  scaffoldCommand,
  setAppName,
  warnUnpatchedEarly,
  warnUnpatchedEndpointCors,
  warnUnpatchedHttpSecurity,
} from "./scaffold";

interface ExecCall {
  cmd: string;
  args: string[];
  cwd: string;
  env?: Record<string, string> | undefined;
}

const STOCK_PROVIDERS = `<?php

return [
    App\\Providers\\AppServiceProvider::class,
    App\\Providers\\Filament\\AdminPanelProvider::class,
];
`;

const SANCTUM_MIGRATION = `<?php

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        Schema::create('personal_access_tokens', function (Blueprint $table) {
            $table->id();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('personal_access_tokens');
    }
};
`;
// Older releases of the package declare no return type.
const SPATIE_MIGRATION = `<?php

return new class extends Migration
{
    public function up()
    {
        Schema::create('roles', static function (Blueprint $table) {});
    }

    public function down()
    {
        Schema::drop('roles');
    }
};
`;

/** The migration an artisan command publishes, named by the time it does. */
const publishedBy = (args: readonly string[], time: string): [string, string] | undefined =>
  args.includes("install:api")
    ? [`${time}_create_personal_access_tokens_table.php`, SANCTUM_MIGRATION]
    : args.includes("vendor:publish")
      ? [`${time}_create_permission_tables.php`, SPATIE_MIGRATION]
      : undefined;

const fakeIo = (opts: {
  files?: Record<string, string>;
  execResults?: number[];
  /** When the artisan commands run, or null where they publish nothing. */
  time?: string | null;
}): {
  io: Io;
  calls: ExecCall[];
  lines: string[];
  written: Record<string, string>;
  madeDirs: string[];
} => {
  const calls: ExecCall[] = [];
  const madeDirs: string[] = [];
  const lines: string[] = [];
  const written: Record<string, string> = {};
  const files: Record<string, string> = {
    "/proj/app/bootstrap/providers.php": STOCK_PROVIDERS,
    ...(opts.files ?? {}),
  };
  const execResults = opts.execResults ?? [];
  const io: Io = {
    readFile: (p) =>
      p in files ? Promise.resolve(files[p]!) : Promise.reject(new Error(`ENOENT ${p}`)),
    writeFile: (p, c) => {
      written[p] = c;
      return Promise.resolve();
    },
    materialize: () => Promise.resolve(),
    mirror: () => Promise.resolve(NOTHING_MIRRORED),
    makeDir: (p) => {
      madeDirs.push(p);
      return Promise.resolve();
    },
    list: (dir) =>
      Promise.resolve(Object.keys(files).flatMap((p) => (dirname(p) === dir ? [basename(p)] : []))),
    remove: (p) => {
      delete files[p];
      delete written[p];
      return Promise.resolve();
    },
    exec: (cmd, args, cwd, env) => {
      calls.push({ cmd, args, cwd, env });
      const time = opts.time === undefined ? "2026_12_26_035643" : opts.time;
      const published = time === null ? undefined : publishedBy(args, time);
      if (published !== undefined)
        files[`${cwd}/database/migrations/${published[0]}`] = published[1];
      return Promise.resolve(execResults[calls.length - 1] ?? 0);
    },
    out: (l) => lines.push(l),
    cwd: "/proj",
  };
  return { io, calls, lines, written, madeDirs };
};

const STOCK_USER = `<?php

namespace App\\Models;

use Illuminate\\Database\\Eloquent\\Factories\\HasFactory;
use Illuminate\\Foundation\\Auth\\User as Authenticatable;
use Illuminate\\Notifications\\Notifiable;

class User extends Authenticatable
{
    use HasFactory, Notifiable;
}
`;

const FULL_TRAIT_USE =
  "use HasFactory, Notifiable, \\Spatie\\Permission\\Traits\\HasRoles, \\Laravel\\Sanctum\\HasApiTokens;";
const MILLISECOND_DATE_FORMAT = `
    /** Strapi keeps a user's timestamps to the millisecond, as a Strapi API style app does. */
    public function getDateFormat(): string
    {
        return trait_exists(\\App\\Models\\Concerns\\HasMillisecondTimestamps::class) ? 'Y-m-d H:i:s.v' : parent::getDateFormat();
    }
`;
// The shape an app scaffolded between admin roles and separate admin accounts has.
const ADMIN_TRAIT_USE = FULL_TRAIT_USE.replace(";", ", \\App\\Models\\Concerns\\AdminAccess;");
// The shape left by the non-strapi boot workflow, which adds HasRoles but not HasApiTokens.
const ROLES_ONLY_USER = STOCK_USER.replace(
  "use HasFactory, Notifiable;",
  "use HasFactory, Notifiable, \\Spatie\\Permission\\Traits\\HasRoles;",
);

describe("patchUserModel", () => {
  it("adds the HasRoles and HasApiTokens traits to the stock User model", () => {
    const patched = patchUserModel(STOCK_USER);
    expect(patched).toContain(FULL_TRAIT_USE);
    expect(isPatchedUserModel(patched)).toBe(true);
  });

  // Without this arm the HasApiTokens-less roles-only form fell through unchanged, so Sanctum
  // token creation blew up at runtime instead of at scaffold time.
  it("upgrades a User model that already has HasRoles but not HasApiTokens", () => {
    const patched = patchUserModel(ROLES_ONLY_USER);
    expect(patched).toContain(FULL_TRAIT_USE);
    expect(patched).not.toBe(ROLES_ONLY_USER);
  });

  it("is idempotent", () => {
    const once = patchUserModel(STOCK_USER);
    expect(patchUserModel(once)).toBe(once);
  });

  // Admin accounts are AdminUser rows, as Strapi keeps admin_users apart from up_users: an API
  // user is never a Filament user.
  it("leaves the User out of the admin", () => {
    for (const source of [STOCK_USER, ROLES_ONLY_USER]) {
      const patched = patchUserModel(source);
      expect(patched).not.toContain("FilamentUser");
      expect(patched).not.toContain("AdminAccess");
    }
  });

  // The generated AdminAccess still exists, and lets no User in, so an older app keeps booting.
  it("leaves the traits of a User model patched with the admin access before as they are", () => {
    const before = STOCK_USER.replace("use HasFactory, Notifiable;", ADMIN_TRAIT_USE).replace(
      "class User extends Authenticatable\n",
      "class User extends Authenticatable implements \\Filament\\Models\\Contracts\\FilamentUser\n",
    );
    const patched = patchUserModel(before);
    expect(patched).toContain(`    ${ADMIN_TRAIT_USE}\n${MILLISECOND_DATE_FORMAT}`);
    expect(patchUserModel(patched)).toBe(patched);
    expect(isPatchedUserModel(before)).toBe(true);
  });

  // Strapi keeps a user's timestamps to the millisecond. The concern exists only in a Strapi API
  // style app, whose migration widens the columns; any other app keeps Laravel's format.
  it("keeps a user's timestamps to the millisecond where the app has the concern for it", () => {
    const patched = patchUserModel(STOCK_USER);
    expect(patched).toContain(`    ${FULL_TRAIT_USE}\n${MILLISECOND_DATE_FORMAT}`);
    expect(patchUserModel(ROLES_ONLY_USER)).toContain(MILLISECOND_DATE_FORMAT);
    // A model patched before the date format gets it once.
    const traitsOnly = STOCK_USER.replace("use HasFactory, Notifiable;", FULL_TRAIT_USE);
    expect(patchUserModel(traitsOnly)).toBe(patched);
  });
});

// The panel `php artisan filament:install --panels` writes, cut to what the patch reads.
const STOCK_PANEL = `<?php

namespace App\\Providers\\Filament;

class AdminPanelProvider extends PanelProvider
{
    public function panel(Panel $panel): Panel
    {
        return $panel
            ->default()
            ->id('admin')
            ->path('admin')
            ->login()
            ->colors([
                'primary' => Color::Amber,
            ]);
    }
}
`;

// The admin guard's accounts are checked through camis's own user provider (one hash check
// whatever the email finds), which a service provider registers; the Strapi storage layout has no
// admin accounts, so the entry is guarded by the class existing.
describe("patchBootstrapProviders", () => {
  const ENTRY =
    "    ...(class_exists(\\App\\Providers\\CamisAuthServiceProvider::class) ? [\\App\\Providers\\CamisAuthServiceProvider::class] : []),";
  it("registers camis's auth service provider when it exists", () => {
    const patched = patchBootstrapProviders(STOCK_PROVIDERS);
    expect(patched).toContain(ENTRY);
    expect(patched.indexOf("AdminPanelProvider::class")).toBeLessThan(patched.indexOf(ENTRY));
  });
  it("is idempotent", () => {
    const once = patchBootstrapProviders(STOCK_PROVIDERS);
    expect(patchBootstrapProviders(once)).toBe(once);
  });
  // Laravel writes the file with PHP_EOL, and a hand-edited one may use any indent or form.
  it.each([
    [
      "CRLF line endings",
      STOCK_PROVIDERS.replaceAll("\n", "\r\n"),
      "    App\\Providers\\Filament\\AdminPanelProvider::class,\r\n" + ENTRY + "\r\n];",
    ],
    [
      "a tab indent",
      STOCK_PROVIDERS.replaceAll("    ", "\t"),
      "\tApp\\Providers\\Filament\\AdminPanelProvider::class,\n" +
        ENTRY.replace("    ", "\t") +
        "\n];",
    ],
    [
      "no trailing comma",
      STOCK_PROVIDERS.replace("AdminPanelProvider::class,", "AdminPanelProvider::class"),
      "    App\\Providers\\Filament\\AdminPanelProvider::class,\n" + ENTRY + "\n];",
    ],
    [
      "a leading backslash",
      STOCK_PROVIDERS.replace("    App\\Providers\\Filament", "    \\App\\Providers\\Filament"),
      "    \\App\\Providers\\Filament\\AdminPanelProvider::class,\n" + ENTRY + "\n];",
    ],
  ])("registers the provider after an entry with %s, idempotently", (_form, source, expected) => {
    const once = patchBootstrapProviders(source);
    expect(once).toContain(expected);
    expect(patchBootstrapProviders(once)).toBe(once);
  });
  it("is patched by the scaffold", async () => {
    const { io, written } = fakeIo({
      files: {
        "/proj/app/app/Models/User.php": STOCK_USER,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    expect(await scaffoldCommand("filament", "app", io)).toBe(0);
    expect(written["/proj/app/bootstrap/providers.php"]).toContain(ENTRY);
  });
});

describe("patchAdminPanelProvider", () => {
  // Admin accounts are AdminUser rows on the generated admin guard, apart from the API's users.
  it("signs the admin panel in on the admin guard", () => {
    expect(patchAdminPanelProvider(STOCK_PANEL)).toContain(
      "            ->login()\n            ->authGuard('admin')\n            ->profile(",
    );
  });

  it("is idempotent", () => {
    const once = patchAdminPanelProvider(STOCK_PANEL);
    expect(patchAdminPanelProvider(once)).toBe(once);
  });

  // Strapi's profile page sets an admin's interface language, which the whole admin then speaks.
  it("gives the panel the admin's profile page and interface language", () => {
    const patched = patchAdminPanelProvider(STOCK_PANEL);
    // An app on Strapi's storage layout has neither class, and its panel must still boot.
    expect(patched).toContain(
      "->profile(class_exists(\\App\\Filament\\Pages\\AdminProfile::class) ? \\App\\Filament\\Pages\\AdminProfile::class : null, isSimple: false)",
    );
    expect(patched).toContain(
      "->middleware(class_exists(\\App\\Http\\Middleware\\AdminLocale::class) ? [\\App\\Http\\Middleware\\AdminLocale::class] : [], isPersistent: true)",
    );
  });

  // Strapi's config/admin url, imported as CAMIS_ADMIN_PATH; the admin API stays at /admin.
  it("serves the panel at the configured admin path", () => {
    const patched = patchAdminPanelProvider(STOCK_PANEL);
    expect(patched).toContain("            ->path(config('camis-admin.path', 'admin'))\n");
    expect(patched).not.toContain("->path('admin')");
  });

  it("adds them to a panel an earlier camis already put on the admin guard", () => {
    const earlier = STOCK_PANEL.replace(
      "            ->login()\n",
      "            ->login()\n            ->authGuard('admin')\n",
    );
    expect(patchAdminPanelProvider(earlier)).toBe(patchAdminPanelProvider(STOCK_PANEL));
  });
});

const STOCK_BOOTSTRAP = `<?php

use Illuminate\\Foundation\\Application;
use Illuminate\\Foundation\\Configuration\\Exceptions;
use Illuminate\\Foundation\\Configuration\\Middleware;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        //
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        //
    })->create();
`;

// Laravel 12's stock bootstrap/app.php registers no API routes; on the laravel layout
// `php artisan install:api` adds them, but the strapi layout skips that step (it would install
// Sanctum), so without this patch every generated /api route 404s.
describe("patchBootstrapApp", () => {
  it("registers routes/api.php on the stock Laravel 12 bootstrap", () => {
    expect(patchBootstrapApp(STOCK_BOOTSTRAP)).toContain("api: __DIR__.'/../routes/api.php',");
  });

  it("keeps the console and web entries", () => {
    const patched = patchBootstrapApp(STOCK_BOOTSTRAP);
    expect(patched).toContain("web: __DIR__.'/../routes/web.php',");
    expect(patched).toContain("commands: __DIR__.'/../routes/console.php',");
  });

  it("is idempotent", () => {
    const once = patchBootstrapApp(STOCK_BOOTSTRAP);
    expect(patchBootstrapApp(once)).toBe(once);
  });

  it("leaves an unrecognised bootstrap unchanged so the caller can fail loudly", () => {
    const hand = STOCK_BOOTSTRAP.replace("commands: __DIR__.'/../routes/console.php',", "");
    expect(patchBootstrapApp(hand)).toBe(hand);
  });
});

// Strapi's sentry plugin reports what a request throws; Laravel's SDK does so once its
// integration handles the app's exceptions. Guarded, so an app without the SDK still boots.
describe("patchBootstrapExceptions", () => {
  it("hands the app's exceptions to Sentry when its SDK is installed", () => {
    const patched = patchBootstrapExceptions(STOCK_BOOTSTRAP);
    expect(patched).toContain(`    ->withExceptions(function (Exceptions $exceptions): void {
        // camis: report to Sentry, as Strapi's sentry plugin did, once sentry/sentry-laravel is installed.
        if (class_exists(\\Sentry\\Laravel\\Integration::class)) {
            \\Sentry\\Laravel\\Integration::handles($exceptions);
        }
    })`);
  });

  it("is idempotent", () => {
    const once = patchBootstrapExceptions(STOCK_BOOTSTRAP);
    expect(patchBootstrapExceptions(once)).toBe(once);
  });

  it("leaves an unrecognised bootstrap unchanged so the caller can fail loudly", () => {
    const hand = STOCK_BOOTSTRAP.replace("        //\n    })->create();", "    })->create();");
    expect(patchBootstrapExceptions(hand)).toBe(hand);
  });
});

// routes/api.php prepends StrapiErrors to the `api` group, but `php artisan route:cache` skips route
// files on every later request, so a cached app lost the error envelope and 500'd unauthenticated
// requests. bootstrap/app.php runs on every request, cached or not.
describe("patchBootstrapMiddleware", () => {
  const LINE = "$middleware->prependToGroup('api', \\App\\Http\\Middleware\\StrapiErrors::class);";
  it("prepends StrapiErrors to the api group when the generated middleware exists", () => {
    const patched = patchBootstrapMiddleware(STOCK_BOOTSTRAP);
    expect(patched).toContain("if (class_exists(\\App\\Http\\Middleware\\StrapiErrors::class)) {");
    expect(patched).toContain(LINE);
    expect(patched).not.toContain("        //\n    })\n    ->withExceptions");
  });
  // Strapi stores a string as sent: Laravel's global middleware would trim it and turn "" into null.
  it("keeps Strapi's routes' strings as sent", () => {
    const patched = patchBootstrapMiddleware(STOCK_BOOTSTRAP);
    expect(patched).toContain(
      "$strapiRoutes = fn (\\Illuminate\\Http\\Request $request): bool => $request->is('api', 'api/*', 'graphql');",
    );
    expect(patched).toContain("$middleware->trimStrings(except: [$strapiRoutes]);");
    expect(patched).toContain("$middleware->convertEmptyStringsToNull(except: [$strapiRoutes]);");
  });
  // Laravel's priority sort runs ThrottleRequests ahead of any unlisted route middleware, so a body
  // StrapiJsonBody refuses would take a throttle turn first unless it is listed ahead of it.
  it("runs the JSON body check ahead of Laravel's throttle", () => {
    expect(patchBootstrapMiddleware(STOCK_BOOTSTRAP)).toContain(
      "$middleware->prependToPriorityList(\\Illuminate\\Routing\\Middleware\\ThrottleRequests::class, \\App\\Http\\Middleware\\StrapiJsonBody::class);",
    );
  });
  it("is idempotent", () => {
    const once = patchBootstrapMiddleware(STOCK_BOOTSTRAP);
    expect(patchBootstrapMiddleware(once)).toBe(once);
  });
  it("leaves a customised withMiddleware unchanged so the caller can fail loudly", () => {
    const hand = STOCK_BOOTSTRAP.replace(
      "        //\n",
      "        $middleware->trustProxies(at: '*');\n",
    );
    expect(patchBootstrapMiddleware(hand)).toBe(hand);
  });
});

// Laravel's HandleCors is global and runs before routing, so it would answer an endpoint's preflight
// with the app's CORS settings and add its own headers to that endpoint's answers: an endpoint that
// answers browsers itself (crossOrigin) is skipped, from bootstrap/app.php, which runs on every request.
describe("patchBootstrapEndpointCors", () => {
  const SKIP =
    "\\Illuminate\\Http\\Middleware\\HandleCors::skipWhen(\\App\\Http\\Middleware\\StrapiEndpointCors::answers(...));";
  it("leaves the app's CORS off the routes that answer browsers themselves, once the middleware exists", () => {
    const patched = patchBootstrapEndpointCors(patchBootstrapMiddleware(STOCK_BOOTSTRAP));
    expect(patched).toContain(
      "if (class_exists(\\App\\Http\\Middleware\\StrapiEndpointCors::class)) {",
    );
    expect(patched).toContain(SKIP);
    expect(patched.indexOf(SKIP)).toBeGreaterThan(patched.indexOf("convertEmptyStringsToNull"));
    expect(patched.indexOf(SKIP)).toBeLessThan(patched.indexOf("->withExceptions"));
  });
  it("is idempotent", () => {
    const once = patchBootstrapEndpointCors(patchBootstrapMiddleware(STOCK_BOOTSTRAP));
    expect(patchBootstrapEndpointCors(once)).toBe(once);
  });
  it("leaves a bootstrap without camis's middleware block unchanged so the caller can fail loudly", () => {
    expect(patchBootstrapEndpointCors(STOCK_BOOTSTRAP)).toBe(STOCK_BOOTSTRAP);
  });
});

describe("warnUnpatchedEndpointCors", () => {
  const result = (paths: string[]) => ({
    files: paths.map((path) => ({ path, content: "" })),
    manifest: { generator: "camis", files: [] },
    gaps: { target: "filament", gaps: [] },
  });
  const CORS = "app/Http/Middleware/StrapiEndpointCors.php";
  const unpatched = patchBootstrapMiddleware(STOCK_BOOTSTRAP);

  it("warns, with the lines to add, when an endpoint answers browsers and bootstrap/app.php does not skip the app's CORS for it", async () => {
    const { io, lines } = fakeIo({ files: { "/proj/app/bootstrap/app.php": unpatched } });
    await warnUnpatchedEndpointCors(io, result([CORS]), "/proj/app");
    const output = lines.join("\n");
    expect(output).toContain(
      "⚠ filament: /proj/app/bootstrap/app.php does not leave Laravel's CORS off the endpoints that answer browsers themselves (crossOrigin)",
    );
    expect(output).toContain("StrapiEndpointCors::answers(...)");
  });
  it("is quiet once patched, before the app is scaffolded, and without such an endpoint", async () => {
    for (const [files, paths] of [
      [{ "/proj/app/bootstrap/app.php": patchBootstrapEndpointCors(unpatched) }, [CORS]],
      [{}, [CORS]],
      [{ "/proj/app/bootstrap/app.php": unpatched }, []],
    ] as const) {
      const { io, lines } = fakeIo({ files });
      await warnUnpatchedEndpointCors(io, result([...paths]), "/proj/app");
      expect(lines).toEqual([]);
    }
  });
});

// The response headers wrap every route of the api group (the content API, the admin API, GraphQL,
// the transfer routes and hand-written ones), registered where route:cache cannot lose them; the
// https check runs for every request, after Laravel's TrustProxies has read the proxy's headers.
describe("patchBootstrapHttpSecurity", () => {
  const HEADERS =
    "$middleware->prependToGroup('api', \\App\\Http\\Middleware\\CamisSecurityHeaders::class);";
  const HTTPS = "$middleware->append(\\App\\Http\\Middleware\\CamisForceHttps::class);";
  it("adds the headers to the api group and the https check to every request, once the middleware exists", () => {
    const patched = patchBootstrapHttpSecurity(patchBootstrapMiddleware(STOCK_BOOTSTRAP));
    expect(patched).toContain(
      "if (class_exists(\\App\\Http\\Middleware\\CamisSecurityHeaders::class)) {",
    );
    expect(patched).toContain(HEADERS);
    expect(patched).toContain(HTTPS);
    // Prepended after StrapiErrors, so it wraps the error envelope's answers too.
    expect(patched.indexOf(HEADERS)).toBeGreaterThan(patched.indexOf("StrapiErrors::class);"));
    expect(patched.indexOf(HTTPS)).toBeLessThan(patched.indexOf("->withExceptions"));
  });
  it("is idempotent, and keeps the endpoint CORS lines", () => {
    const once = patchBootstrapHttpSecurity(
      patchBootstrapEndpointCors(patchBootstrapMiddleware(STOCK_BOOTSTRAP)),
    );
    expect(patchBootstrapHttpSecurity(once)).toBe(once);
    expect(once).toContain("StrapiEndpointCors::answers(...)");
  });
  it("leaves a bootstrap without camis's middleware block unchanged so the caller can fail loudly", () => {
    expect(patchBootstrapHttpSecurity(STOCK_BOOTSTRAP)).toBe(STOCK_BOOTSTRAP);
  });
  it("is part of every scaffold", async () => {
    for (const storage of ["laravel", "strapi"] as const) {
      const { io, written, lines } = fakeIo({
        files: {
          "/proj/app/app/Models/User.php": STOCK_USER,
          "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
          "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
          "/proj/app/bootstrap/providers.php": STOCK_PROVIDERS,
        },
      });
      expect(await scaffoldCommand("filament", "app", io, { storage })).toBe(0);
      expect(written["/proj/app/bootstrap/app.php"]).toContain(HEADERS);
      expect(lines).toContain(
        "✓ patched bootstrap/app.php to send the security headers on API answers and check CAMIS_FORCE_HTTPS",
      );
    }
  });
});

// Debug is turned off and the response headers are hooked up before any provider registers, so a
// provider that fails to register never answers with Laravel's debug page, and every answer gets the
// headers: the admin panel's, Laravel's own, its failures'. bootstrap/app.php is the one file every
// request runs before the providers.
// What camis scaffold writes into bootstrap/app.php, as one function a hand-written scaffold (CI's
// jobs) calls too, so none misses a patch the CLI applies (the early one was missed: #147).
describe("patchBootstrapForCamis", () => {
  const WHOLE = [
    "routes/api.php",
    "StrapiErrors::class",
    "StrapiEndpointCors::answers",
    "CamisSecurityHeaders::class",
    "CamisBootstrap::register($app)",
    "Integration::handles(",
    "routes/transfer.php",
    "routes/graphql.php",
  ];
  it("applies every patch camis scaffold applies, once", () => {
    const patched = patchBootstrapForCamis(STOCK_BOOTSTRAP, { storage: "strapi", graphql: true });
    if (!patched.ok) throw new Error(patched.error);
    for (const part of WHOLE) expect(patched.source, part).toContain(part);
    expect(patchBootstrapForCamis(patched.source, { storage: "strapi", graphql: true })).toEqual(
      patched,
    );
  });
  it("leaves the api routes to install:api on the laravel layout, and GraphQL's out unless asked", () => {
    const patched = patchBootstrapForCamis(STOCK_BOOTSTRAP, { storage: "laravel", graphql: false });
    if (!patched.ok) throw new Error(patched.error);
    expect(patched.source).not.toContain("routes/api.php");
    expect(patched.source).not.toContain("routes/graphql.php");
    expect(patched.source).toContain("CamisBootstrap::register($app)");
  });
  it("says which patch did not apply, rather than writing a part-patched file", () => {
    expect(
      patchBootstrapForCamis(
        STOCK_BOOTSTRAP.replace(
          "        //\n    })\n    ->withExceptions",
          "    })\n    ->withExceptions",
        ),
        {
          storage: "laravel",
          graphql: true,
        },
      ),
    ).toEqual({
      ok: false,
      error: "`->withMiddleware(...)` is not the stock Laravel 12 form",
    });
    expect(
      patchBootstrapForCamis(
        STOCK_BOOTSTRAP.replace("})->create();", "})\n    ->create();\n// ->create();"),
        {
          storage: "laravel",
          graphql: true,
        },
      ),
    ).toEqual({ ok: false, error: "no single `return Application::configure(` … `->create();`" });
  });
});

describe("patchBootstrapEarly", () => {
  const HOOK = "\\App\\Support\\CamisBootstrap::register($app);";
  it("hands the application to CamisBootstrap once it exists, before it is returned", () => {
    const patched = patchBootstrapEarly(STOCK_BOOTSTRAP);
    expect(patched).toContain("$app = Application::configure(basePath: dirname(__DIR__))");
    expect(patched).not.toContain("return Application::configure(");
    expect(patched).toContain("if (class_exists(\\App\\Support\\CamisBootstrap::class)) {");
    expect(patched).toContain(HOOK);
    expect(patched.indexOf("->create();")).toBeLessThan(patched.indexOf(HOOK));
    expect(patched.trimEnd().endsWith("return $app;")).toBe(true);
  });
  it("is idempotent, and keeps every other camis patch", () => {
    const others = patchBootstrapHttpSecurity(
      patchBootstrapEndpointCors(patchBootstrapMiddleware(patchBootstrapApp(STOCK_BOOTSTRAP))),
    );
    const once = patchBootstrapEarly(others);
    expect(patchBootstrapEarly(once)).toBe(once);
    expect(once).toContain("CamisSecurityHeaders::class");
    expect(once).toContain("routes/api.php");
  });
  it("leaves a bootstrap without one `return Application::configure(` and one `->create();` unchanged", () => {
    const twice = `${STOCK_BOOTSTRAP}// ->create();\n`;
    expect(patchBootstrapEarly(twice)).toBe(twice);
    const assigned = STOCK_BOOTSTRAP.replace("return Application", "$built = Application");
    expect(patchBootstrapEarly(assigned)).toBe(assigned);
  });
  it("is part of every scaffold", async () => {
    for (const storage of ["laravel", "strapi"] as const) {
      const { io, written, lines } = fakeIo({
        files: {
          "/proj/app/app/Models/User.php": STOCK_USER,
          "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
          "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
          "/proj/app/bootstrap/providers.php": STOCK_PROVIDERS,
        },
      });
      expect(await scaffoldCommand("filament", "app", io, { storage })).toBe(0);
      expect(written["/proj/app/bootstrap/app.php"]).toContain(HOOK);
      expect(lines).toContain(
        "✓ patched bootstrap/app.php to turn debug off outside development and send the security headers on every answer, before any provider registers",
      );
    }
  });
});

describe("warnUnpatchedEarly", () => {
  const result = (paths: string[]) => ({
    files: paths.map((path) => ({ path, content: "" })),
    manifest: { generator: "camis", files: [] },
    gaps: { target: "filament", gaps: [] },
  });
  const EARLY = "app/Support/CamisBootstrap.php";

  it("warns, with the lines to add, when bootstrap/app.php does not hand the app to CamisBootstrap", async () => {
    const { io, lines } = fakeIo({ files: { "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP } });
    await warnUnpatchedEarly(io, result([EARLY]), "/proj/app");
    const output = lines.join("\n");
    expect(output).toContain(
      "⚠ filament: /proj/app/bootstrap/app.php does not hand the app to CamisBootstrap, so debug follows APP_DEBUG in production and only API answers carry the security headers.",
    );
    expect(output).toContain("\\App\\Support\\CamisBootstrap::register($app);");
  });
  it("is quiet once patched, before the app is scaffolded, and when no such file is emitted", async () => {
    for (const [files, paths] of [
      [{ "/proj/app/bootstrap/app.php": patchBootstrapEarly(STOCK_BOOTSTRAP) }, [EARLY]],
      [{}, [EARLY]],
      [{ "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP }, []],
    ] as const) {
      const { io, lines } = fakeIo({ files });
      await warnUnpatchedEarly(io, result([...paths]), "/proj/app");
      expect(lines).toEqual([]);
    }
  });
});

describe("warnUnpatchedHttpSecurity", () => {
  const result = (paths: string[]) => ({
    files: paths.map((path) => ({ path, content: "" })),
    manifest: { generator: "camis", files: [] },
    gaps: { target: "filament", gaps: [] },
  });
  const HEADERS = "app/Http/Middleware/CamisSecurityHeaders.php";
  const unpatched = patchBootstrapMiddleware(STOCK_BOOTSTRAP);

  it("warns, with the lines to add, when bootstrap/app.php does not register the headers", async () => {
    const { io, lines } = fakeIo({ files: { "/proj/app/bootstrap/app.php": unpatched } });
    await warnUnpatchedHttpSecurity(io, result([HEADERS]), "/proj/app");
    const output = lines.join("\n");
    expect(output).toContain(
      "⚠ filament: /proj/app/bootstrap/app.php does not send the security headers or check CAMIS_FORCE_HTTPS",
    );
    expect(output).toContain("CamisSecurityHeaders::class");
    expect(output).toContain("CamisForceHttps::class");
  });
  it("is quiet once patched, before the app is scaffolded, and on the Laravel API style", async () => {
    for (const [files, paths] of [
      [{ "/proj/app/bootstrap/app.php": patchBootstrapHttpSecurity(unpatched) }, [HEADERS]],
      [{}, [HEADERS]],
      [{ "/proj/app/bootstrap/app.php": unpatched }, []],
    ] as const) {
      const { io, lines } = fakeIo({ files });
      await warnUnpatchedHttpSecurity(io, result([...paths]), "/proj/app");
      expect(lines).toEqual([]);
    }
  });
});

// Strapi serves GraphQL at /graphql, beside /api, so its route file is loaded on its own, inside
// withRouting so that route:cache keeps it; a project generated without GraphQL has no such file.
describe("patchBootstrapGraphql", () => {
  it("loads routes/graphql.php in the api middleware group when the file exists", () => {
    const patched = patchBootstrapGraphql(STOCK_BOOTSTRAP);
    expect(patched).toContain("then: function (): void {");
    expect(patched).toContain("if (is_file(__DIR__.'/../routes/graphql.php')) {");
    expect(patched).toContain(
      "\\Illuminate\\Support\\Facades\\Route::middleware('api')->group(__DIR__.'/../routes/graphql.php');",
    );
    expect(patched).toContain("health: '/up',");
  });
  it("is idempotent", () => {
    const once = patchBootstrapGraphql(STOCK_BOOTSTRAP);
    expect(patchBootstrapGraphql(once)).toBe(once);
  });
  it("leaves a bootstrap without the stock health route unchanged so the caller can fail loudly", () => {
    const hand = STOCK_BOOTSTRAP.replace("        health: '/up',\n", "");
    expect(patchBootstrapGraphql(hand)).toBe(hand);
  });
});

// Strapi's transfer runner is /admin/transfer/runner/*, outside /api; its route file is loaded the
// same way, in the one `then` callback GraphQL's may already have opened.
describe("patchBootstrapTransfer", () => {
  const loads = (source: string, file: string) =>
    source.includes(
      `\\Illuminate\\Support\\Facades\\Route::middleware('api')->group(__DIR__.'/../routes/${file}');`,
    );
  it("loads routes/transfer.php in the api middleware group when the file exists", () => {
    const patched = patchBootstrapTransfer(STOCK_BOOTSTRAP);
    expect(patched).toContain("if (is_file(__DIR__.'/../routes/transfer.php')) {");
    expect(loads(patched, "transfer.php")).toBe(true);
  });
  it("shares one then callback with GraphQL, whichever is patched first", () => {
    for (const patched of [
      patchBootstrapTransfer(patchBootstrapGraphql(STOCK_BOOTSTRAP)),
      patchBootstrapGraphql(patchBootstrapTransfer(STOCK_BOOTSTRAP)),
    ]) {
      expect(patched.split("then: function").length).toBe(2);
      expect(loads(patched, "transfer.php")).toBe(true);
      expect(loads(patched, "graphql.php")).toBe(true);
    }
  });
  it("is idempotent", () => {
    const once = patchBootstrapTransfer(STOCK_BOOTSTRAP);
    expect(patchBootstrapTransfer(once)).toBe(once);
  });
  it("leaves a bootstrap without the stock health route unchanged so the caller can fail loudly", () => {
    const hand = STOCK_BOOTSTRAP.replace("        health: '/up',\n", "");
    expect(patchBootstrapTransfer(hand)).toBe(hand);
  });
});

const STOCK_CONSOLE = `<?php

use Illuminate\\Foundation\\Inspiring;
use Illuminate\\Support\\Facades\\Artisan;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');
`;

describe("patchConsoleRoutes", () => {
  it("loads the generated routes/schedule.php when there is one", () => {
    const patched = patchConsoleRoutes(STOCK_CONSOLE);
    expect(patched.startsWith(STOCK_CONSOLE)).toBe(true);
    expect(patched).toContain(`if (is_file(__DIR__.'/schedule.php')) {
    require __DIR__.'/schedule.php';
}`);
  });
  it("is idempotent", () => {
    const once = patchConsoleRoutes(STOCK_CONSOLE);
    expect(patchConsoleRoutes(once)).toBe(once);
  });
});

describe("setAppName", () => {
  const STOCK_ENV = "APP_NAME=Laravel\nAPP_ENV=local\n";

  it("replaces the skeleton's Laravel name, which the admin shows as its brand", () => {
    expect(setAppName(STOCK_ENV, "sitlab")).toBe("APP_NAME=sitlab\nAPP_ENV=local\n");
  });

  it("quotes a name a bare .env value cannot hold, escaping what would expand", () => {
    expect(setAppName(STOCK_ENV, 'My "$HOME" site')).toBe(
      'APP_NAME="My \\"\\$HOME\\" site"\nAPP_ENV=local\n',
    );
  });

  it("adds the line to an env file without one", () => {
    expect(setAppName("APP_ENV=local\n", "sitlab")).toBe("APP_NAME=sitlab\nAPP_ENV=local\n");
  });
});

describe("scaffoldCommand", () => {
  it("names the app in .env and .env.example, on either storage layout", async () => {
    for (const storage of ["laravel", "strapi"] as const) {
      const { io, written, lines } = fakeIo({
        files: {
          "/proj/app/.env": "APP_NAME=Laravel\n",
          "/proj/app/.env.example": "APP_NAME=Laravel\n",
          "/proj/app/app/Models/User.php": STOCK_USER,
          "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
          "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
        },
      });
      expect(await scaffoldCommand("filament", "app", io, { storage, appName: "sitlab" })).toBe(0);
      expect(written["/proj/app/.env"]).toBe("APP_NAME=sitlab\n");
      expect(written["/proj/app/.env.example"]).toBe("APP_NAME=sitlab\n");
      expect(lines).toContain("✓ named the app sitlab in .env and .env.example");
    }
  });

  it("keeps the skeleton's name when none is given", async () => {
    const { io, written } = fakeIo({
      files: {
        "/proj/app/.env": "APP_NAME=Laravel\n",
        "/proj/app/app/Models/User.php": STOCK_USER,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    expect(await scaffoldCommand("filament", "app", io)).toBe(0);
    expect(written["/proj/app/.env"]).toBeUndefined();
  });

  it("loads the IR's schedules from routes/console.php, on either storage layout", async () => {
    for (const storage of ["laravel", "strapi"] as const) {
      const { io, written } = fakeIo({
        files: {
          "/proj/app/app/Models/User.php": STOCK_USER,
          "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
          "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
          "/proj/app/routes/console.php": STOCK_CONSOLE,
        },
      });
      expect(await scaffoldCommand("filament", "app", io, { storage })).toBe(0);
      expect(written["/proj/app/routes/console.php"]).toBe(patchConsoleRoutes(STOCK_CONSOLE));
    }
  });

  it("creates the app's parent directory before composer runs in it", async () => {
    // `camis new` scaffolds into generated/filament before generated/ exists; spawning composer
    // with a missing cwd fails with ENOENT.
    const { io, calls, madeDirs } = fakeIo({
      files: {
        "/proj/generated/filament/app/Models/User.php": STOCK_USER,
        "/proj/generated/filament/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/generated/filament/bootstrap/app.php": STOCK_BOOTSTRAP,
        "/proj/generated/filament/bootstrap/providers.php": STOCK_PROVIDERS,
      },
    });
    expect(await scaffoldCommand("filament", "generated/filament", io)).toBe(0);
    expect(madeDirs).toEqual(["/proj/generated"]);
    expect(calls[0]!.cwd).toBe("/proj/generated");
  });

  it("installs webonyx/graphql-php and routes /graphql with --graphql", async () => {
    const { io, calls, written } = fakeIo({
      files: {
        "/proj/app/app/Models/User.php": STOCK_USER,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    expect(await scaffoldCommand("filament", "app", io, { graphql: true })).toBe(0);
    expect(calls.at(-1)!.args).toEqual([
      "require",
      "webonyx/graphql-php:^15.19",
      "--no-interaction",
    ]);
    expect(written["/proj/app/bootstrap/app.php"]).toContain("routes/graphql.php");
  });

  it("routes Strapi's transfer runner on every scaffold", async () => {
    const { io, written } = fakeIo({
      files: {
        "/proj/app/app/Models/User.php": STOCK_USER,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    expect(await scaffoldCommand("filament", "app", io)).toBe(0);
    expect(written["/proj/app/bootstrap/app.php"]).toContain("routes/transfer.php");
  });

  it("runs the composer/artisan sequence in order and patches User.php", async () => {
    const { io, calls, written } = fakeIo({
      files: {
        "/proj/app/app/Models/User.php": STOCK_USER,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    const code = await scaffoldCommand("filament", "app", io);
    expect(code).toBe(0);
    expect(written["/proj/app/bootstrap/app.php"]).toContain("prependToGroup('api'");
    expect(written["/proj/app/bootstrap/app.php"]).toContain("Integration::handles($exceptions);");
    expect(written["/proj/app/bootstrap/app.php"]).toContain("StrapiEndpointCors::answers(...)");
    expect(calls.map((c) => `${c.cmd} ${c.args[0] ?? ""}`.trim())).toEqual([
      "composer create-project",
      "composer require",
      "php artisan",
      "php artisan",
      "composer require",
      "php artisan",
    ]);
    expect(calls[0]!.args).toContain("laravel/laravel:^12");
    expect(calls[0]!.cwd).toBe("/proj");
    expect(calls[1]!.args).toContain("filament/filament:^5.0");
    expect(calls[1]!.cwd).toBe("/proj/app");
    expect(calls[2]!.args).toEqual(["artisan", "filament:install", "--panels", "--no-interaction"]);
    expect(calls[3]!.args).toEqual([
      "artisan",
      "install:api",
      "--without-migration-prompt",
      "--no-interaction",
    ]);
    expect(calls[4]!.args).toContain("spatie/laravel-permission");
    expect(calls[5]!.args.join(" ")).toContain("vendor:publish");
    expect(written["/proj/app/app/Models/User.php"]).toContain("HasRoles");
    expect(written["/proj/app/app/Providers/Filament/AdminPanelProvider.php"]).toContain(
      "->authGuard('admin')",
    );
  });

  const STOCK_APP = {
    "/proj/app/app/Models/User.php": STOCK_USER,
    "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
    "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
  };

  it("names the published migrations alike whenever it runs, so that a build's database takes the next's", async () => {
    const builds: Record<string, string>[] = [];
    for (const time of ["2025_01_02_030405", "2026_12_26_035643"]) {
      const { io, written } = fakeIo({ files: STOCK_APP, time });
      expect(await scaffoldCommand("filament", "app", io)).toBe(0);
      expect((await io.list("/proj/app/database/migrations")).length).toBe(0);
      builds.push(written);
    }
    expect(builds[0]).toEqual(builds[1]);
    const names = Object.keys(builds[0]!).filter((p) => p.includes("/migrations/"));
    // After every create migration of camis's (0001_01_02, 0001_01_03), before any of a project's.
    expect(names.map((p) => basename(p))).toEqual([
      "0001_01_04_000000_create_personal_access_tokens_table.php",
      "0001_01_04_000001_create_permission_tables.php",
    ]);
  });

  it("passes over a published migration a database has under the name of an earlier build", async () => {
    const { io, written } = fakeIo({ files: STOCK_APP });
    await scaffoldCommand("filament", "app", io);
    for (const [name, creates] of [
      ["0001_01_04_000000_create_personal_access_tokens_table", "Schema::create('personal_access"],
      ["0001_01_04_000001_create_permission_tables", "Schema::create('roles'"],
    ] as const) {
      const php = written[`/proj/app/database/migrations/${name}.php`]!;
      const guard = "app('migration.repository')->getRan()";
      expect(php.split(guard)).toHaveLength(3);
      expect(php).toContain(`str_ends_with($ran, '${name.slice(17)}')`);
      expect(php.indexOf(guard)).toBeLessThan(php.indexOf(creates));
      expect(php.lastIndexOf(guard)).toBeLessThan(php.indexOf("Schema::drop"));
    }
  });

  // composer create-project ends with an `artisan migrate` of its own.
  it.each(["laravel", "strapi"] as const)(
    "runs nothing on the database the environment names (%s storage), and says what to migrate",
    async (storage) => {
      const { io, calls, lines } = fakeIo({ files: STOCK_APP });
      expect(await scaffoldCommand("filament", "app", io, { storage })).toBe(0);
      expect(calls.length).toBeGreaterThan(1);
      for (const { env } of calls)
        expect(env).toEqual({ DB_CONNECTION: "sqlite", DB_DATABASE: ":memory:", DB_URL: "" });
      // Strapi owns its database's schema: the app adds Laravel's cache tables to it alone.
      const cacheOnly =
        " --force --path=database/migrations/0001_01_01_000001_create_cache_table.php";
      expect(lines.find((line) => line.startsWith("  next:"))).toMatch(
        new RegExp(`php artisan migrate${storage === "laravel" ? "" : cacheOnly}\\)$`),
      );
    },
  );

  it("quotes a folder in the command it names where a shell would split it", async () => {
    const { io, lines } = fakeIo({ files: STOCK_APP });
    expect(await scaffoldCommand("filament", "app", io)).toBe(0);
    expect(lines.find((line) => line.startsWith("  next:"))).toContain("(cd app && ");
    const spaced = Object.fromEntries(
      Object.entries({
        ...STOCK_APP,
        "/proj/app/bootstrap/providers.php": STOCK_PROVIDERS,
      }).map(([path, text]) => [path.replace("/app/", "/my app/"), text]),
    );
    const other = fakeIo({ files: spaced });
    expect(await scaffoldCommand("filament", "my app", other.io)).toBe(0);
    expect(other.lines.find((line) => line.startsWith("  next:"))).toContain('(cd "my app" && ');
  });

  it("fails where a migration to name was not published, or is of a form it does not know", async () => {
    const none = fakeIo({ files: STOCK_APP, time: null });
    expect(await scaffoldCommand("filament", "app", none.io)).toBe(1);
    expect(none.lines.at(-1)).toBe(
      "✗ expected one published migration create_personal_access_tokens_table in /proj/app/database/migrations, found 0",
    );
    const other = fakeIo({ files: STOCK_APP });
    const read = other.io.readFile;
    other.io.readFile = async (p) =>
      (await read(p)).replace("public function down()", "protected function down()");
    expect(await scaffoldCommand("filament", "app", other.io)).toBe(1);
    expect(other.lines.at(-1)).toContain("✗ could not patch");
  });

  it("fails when the admin panel has no stock ->login() line", async () => {
    const { io, lines } = fakeIo({
      files: {
        "/proj/app/app/Models/User.php": STOCK_USER,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL.replace(
          "->login()",
          "->login(CustomLogin::class)",
        ),
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    expect(await scaffoldCommand("filament", "app", io)).toBe(1);
    expect(lines.join("\n")).toContain("admin panel");
  });

  it("refuses a directory that already has composer.json", async () => {
    const { io, calls, lines } = fakeIo({
      files: { "/proj/app/composer.json": "{}" },
    });
    const code = await scaffoldCommand("filament", "app", io);
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(lines.join("\n")).toContain("already");
  });

  it("aborts on the first failing step", async () => {
    const { io, calls } = fakeIo({ execResults: [0, 1] });
    const code = await scaffoldCommand("filament", "app", io);
    expect(code).toBe(1);
    expect(calls).toHaveLength(2);
  });

  // A User model whose trait line has been hand-edited matches nothing; writing it back unchanged
  // would report success and leave an app that cannot issue Sanctum tokens.
  it("fails when the User model matches no known trait line", async () => {
    const unrecognised = STOCK_USER.replace(
      "use HasFactory, Notifiable;",
      "use HasFactory, Notifiable, SomeOtherTrait;",
    );
    const { io, lines, written } = fakeIo({
      files: {
        "/proj/app/app/Models/User.php": unrecognised,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    const code = await scaffoldCommand("filament", "app", io);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("✗");
    expect(lines.join("\n")).toContain("app/Models/User.php");
    expect(written["/proj/app/app/Models/User.php"]).toBeUndefined();
  });

  it("rejects unknown scaffold targets", async () => {
    const { io, lines } = fakeIo({});
    const code = await scaffoldCommand("strapi", "app", io);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("filament");
  });
});

describe("scaffoldCommand — storage strapi", () => {
  it("runs only the two composer steps and never touches User.php", async () => {
    const { io, calls, written } = fakeIo({
      files: { "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP },
    });
    const code = await scaffoldCommand("filament", "app", io, { storage: "strapi" });
    expect(code).toBe(0);
    expect(written["/proj/app/bootstrap/app.php"]).toContain("prependToGroup('api'");
    expect(calls).toMatchObject([
      {
        cmd: "composer",
        args: ["create-project", "laravel/laravel:^12", "/proj/app", "--no-interaction"],
        cwd: "/proj",
      },
      {
        cmd: "composer",
        args: ["require", "firebase/php-jwt", "visus/cuid2", "--no-interaction"],
        cwd: "/proj/app",
      },
    ]);
    expect(written["/proj/app/app/Models/User.php"]).toBeUndefined();
    expect(written["/proj/app/bootstrap/app.php"]).toContain("api: __DIR__.'/../routes/api.php',");
  });

  it("fails when bootstrap/app.php cannot be patched, rather than leaving dead api routes", async () => {
    const { io, lines, written } = fakeIo({
      files: {
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP.replace(
          "commands: __DIR__.'/../routes/console.php',",
          "",
        ),
      },
    });
    const code = await scaffoldCommand("filament", "app", io, { storage: "strapi" });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("bootstrap/app.php");
    expect(written["/proj/app/bootstrap/app.php"]).toBeUndefined();
  });

  it("aborts on the first failing step and never reaches the second", async () => {
    const { io, calls } = fakeIo({ execResults: [1] });
    const code = await scaffoldCommand("filament", "app", io, { storage: "strapi" });
    expect(code).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it("still refuses a directory that already has composer.json", async () => {
    const { io, calls, lines } = fakeIo({
      files: { "/proj/app/composer.json": "{}" },
    });
    const code = await scaffoldCommand("filament", "app", io, { storage: "strapi" });
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(lines.join("\n")).toContain("already");
  });

  it("defaults to the laravel sequence (unchanged) when storage is omitted", async () => {
    const { io, calls } = fakeIo({
      files: {
        "/proj/app/app/Models/User.php": STOCK_USER,
        "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
        "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
      },
    });
    const code = await scaffoldCommand("filament", "app", io);
    expect(code).toBe(0);
    expect(calls).toHaveLength(6);
  });
});

// #147: the scaffold resolved Laravel ^12 and Filament ^5 at run time, so two scaffolds of one
// project could differ. A version can be pinned, and a lock from an earlier scaffold reproduced.
describe("scaffoldCommand — pinned and locked versions", () => {
  const appFiles = {
    "/proj/app/app/Models/User.php": STOCK_USER,
    "/proj/app/app/Providers/Filament/AdminPanelProvider.php": STOCK_PANEL,
    "/proj/app/bootstrap/app.php": STOCK_BOOTSTRAP,
  };
  const lockOf = (...names: string[]): string =>
    JSON.stringify({ packages: names.map((name) => ({ name, version: "v1.0.0" })) });
  const FULL_LOCK = lockOf(
    "laravel/framework",
    "filament/filament",
    "laravel/sanctum",
    "spatie/laravel-permission",
  );

  it("takes the Laravel skeleton and Filament at the versions given", async () => {
    const { io, calls } = fakeIo({ files: appFiles });
    const code = await scaffoldCommand("filament", "app", io, {
      versions: { laravel: "12.4.1", filament: "5.0.3" },
    });
    expect(code).toBe(0);
    expect(calls[0]!.args).toEqual([
      "create-project",
      "laravel/laravel:12.4.1",
      "/proj/app",
      "--no-interaction",
    ]);
    expect(calls[1]!.args).toEqual(["require", "filament/filament:5.0.3", "--no-interaction"]);
  });

  it("installs exactly the packages a lock names, and puts that lock back after the artisan steps", async () => {
    const { io, calls, written, lines } = fakeIo({
      files: {
        ...appFiles,
        "/locks/composer.lock": FULL_LOCK,
        "/locks/composer.json": '{"require":{}}',
      },
    });
    const code = await scaffoldCommand("filament", "app", io, { lock: "/locks/composer.lock" });
    expect(code).toBe(0);
    expect(calls.map((c) => [c.cmd, ...c.args].join(" "))).toEqual([
      "composer create-project laravel/laravel:^12 /proj/app --no-interaction",
      "composer install --no-interaction",
      "php artisan filament:install --panels --no-interaction",
      "php artisan install:api --without-migration-prompt --no-interaction",
      "php artisan vendor:publish --provider=Spatie\\Permission\\PermissionServiceProvider --no-interaction",
      "composer install --no-interaction",
    ]);
    expect(calls.some((c) => c.args[0] === "require")).toBe(false);
    expect(written["/proj/app/composer.lock"]).toBe(FULL_LOCK);
    expect(written["/proj/app/composer.json"]).toBe('{"require":{}}');
    expect(lines).toContain("✓ installed the packages /locks/composer.lock names");
  });

  it("refuses a lock without a package the target needs, or without its composer.json, before running anything", async () => {
    const cases: [Record<string, string>, { graphql?: boolean; storage?: "strapi" }, string][] = [
      [
        { "/locks/composer.lock": lockOf("laravel/framework"), "/locks/composer.json": "{}" },
        {},
        "✗ /locks/composer.lock does not lock filament/filament, laravel/sanctum, spatie/laravel-permission, which this scaffold needs",
      ],
      [
        { "/locks/composer.lock": FULL_LOCK, "/locks/composer.json": "{}" },
        { graphql: true },
        "✗ /locks/composer.lock does not lock webonyx/graphql-php, which this scaffold needs",
      ],
      [
        { "/locks/composer.lock": lockOf("laravel/framework"), "/locks/composer.json": "{}" },
        { storage: "strapi" },
        "✗ /locks/composer.lock does not lock firebase/php-jwt, visus/cuid2, which this scaffold needs",
      ],
      [
        { "/locks/composer.lock": FULL_LOCK },
        {},
        "✗ cannot read /locks/composer.json, which a lock is installed with",
      ],
      [
        { "/locks/composer.lock": "not json", "/locks/composer.json": "{}" },
        {},
        "✗ /locks/composer.lock is not a Composer lock file",
      ],
    ];
    for (const [files, options, message] of cases) {
      const { io, calls, lines } = fakeIo({ files: { ...appFiles, ...files } });
      expect(
        await scaffoldCommand("filament", "app", io, { ...options, lock: "/locks/composer.lock" }),
      ).toBe(1);
      expect(lines).toContain(message);
      expect(calls).toEqual([]);
    }
  });

  it("refuses a Filament version beside a lock, which decides it", async () => {
    const { io, calls, lines } = fakeIo({ files: appFiles });
    const code = await scaffoldCommand("filament", "app", io, {
      lock: "/locks/composer.lock",
      versions: { filament: "5.0.3" },
    });
    expect(code).toBe(1);
    expect(lines).toContain(
      "✗ scaffold takes --filament or --lock, not both: the lock decides Filament's version",
    );
    expect(calls).toEqual([]);
  });

  it("says how to scaffold the same versions again", async () => {
    const { io, lines } = fakeIo({ files: appFiles });
    expect(await scaffoldCommand("filament", "app", io)).toBe(0);
    expect(lines).toContain(
      "  keep app/composer.lock and the Laravel skeleton's version (composer create-project took the newest of ^12): camis scaffold filament <dir> --laravel <that exact version> --lock app/composer.lock installs the same versions again",
    );
  });

  it("names an exact Laravel skeleton version in that line when one was given", async () => {
    const { io, lines } = fakeIo({ files: appFiles });
    expect(await scaffoldCommand("filament", "app", io, { versions: { laravel: "12.4.1" } })).toBe(
      0,
    );
    expect(lines).toContain(
      "  keep app/composer.lock: camis scaffold filament <dir> --laravel 12.4.1 --lock app/composer.lock installs the same versions again",
    );
  });

  // The Strapi storage layout installs no Filament, so a Filament version would be dropped unsaid.
  it("says a Filament version does nothing on the Strapi storage layout", async () => {
    const { io, lines, calls } = fakeIo({ files: appFiles });
    expect(
      await scaffoldCommand("filament", "app", io, {
        storage: "strapi",
        versions: { filament: "5.0.3" },
      }),
    ).toBe(0);
    expect(lines).toContain(
      "⚠ --filament 5.0.3 is not used: the Strapi storage layout installs no Filament",
    );
    expect(calls.some((c) => c.args.some((a) => a.startsWith("filament/filament")))).toBe(false);
  });
});
