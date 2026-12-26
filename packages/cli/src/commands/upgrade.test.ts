import { describe, expect, it } from "vitest";
import { NOTHING_MIRRORED } from "../io";
import type { Io } from "../io";
import {
  changelogBetween,
  compareVersions,
  lineDiff,
  planScaffoldPatches,
  upgradeCommand,
} from "./upgrade";

// bootstrap/app.php as `camis scaffold` wrote it before the security headers and endpoint CORS.
const OLD_BOOTSTRAP = `<?php

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
        then: function (): void {
            if (is_file(__DIR__.'/../routes/transfer.php')) {
                \\Illuminate\\Support\\Facades\\Route::middleware('api')->group(__DIR__.'/../routes/transfer.php');
            }
        },
    )
    ->withMiddleware(function (Middleware $middleware): void {
        if (class_exists(\\App\\Http\\Middleware\\StrapiErrors::class)) {
            $middleware->prependToGroup('api', \\App\\Http\\Middleware\\StrapiErrors::class);
            $middleware->prependToPriorityList(\\Illuminate\\Routing\\Middleware\\ThrottleRequests::class, \\App\\Http\\Middleware\\StrapiJsonBody::class);
            $strapiRoutes = fn (\\Illuminate\\Http\\Request $request): bool => $request->is('api', 'api/*', 'graphql');
            $middleware->trimStrings(except: [$strapiRoutes]);
            $middleware->convertEmptyStringsToNull(except: [$strapiRoutes]);
        }
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        if (class_exists(\\Sentry\\Laravel\\Integration::class)) {
            \\Sentry\\Laravel\\Integration::handles($exceptions);
        }
    })->create();
`;
const CONSOLE =
  "<?php\n\nif (is_file(__DIR__.'/schedule.php')) {\n    require __DIR__.'/schedule.php';\n}\n";

describe("planScaffoldPatches", () => {
  const target = { storageLayout: "strapi" as const, graphql: false };

  it("lists each scaffold change an app made by an older camis lacks", () => {
    const plan = planScaffoldPatches(
      { "bootstrap/app.php": OLD_BOOTSTRAP, "routes/console.php": CONSOLE },
      target,
    );
    expect(plan.failures).toEqual([]);
    expect(plan.patches.map((p) => p.name)).toEqual([
      "bootstrap-endpoint-cors",
      "bootstrap-http-security",
      "bootstrap-early",
    ]);
    const after = plan.patches.at(-1)?.after ?? "";
    expect(after).toContain("StrapiEndpointCors");
    expect(after).toContain("CamisSecurityHeaders");
    expect(after).toContain("CamisBootstrap::register($app);");
  });

  it("finds nothing to do in an app that already has every change", () => {
    const first = planScaffoldPatches(
      { "bootstrap/app.php": OLD_BOOTSTRAP, "routes/console.php": CONSOLE },
      target,
    );
    const current = first.patches.at(-1)?.after ?? "";
    expect(
      planScaffoldPatches({ "bootstrap/app.php": current, "routes/console.php": CONSOLE }, target),
    ).toEqual({
      patches: [],
      failures: [],
    });
  });

  it("reports a file it does not recognise instead of skipping it", () => {
    const plan = planScaffoldPatches(
      { "bootstrap/app.php": "<?php // rewritten by hand\n", "routes/console.php": CONSOLE },
      target,
    );
    expect(plan.failures).toContain(
      "bootstrap/app.php: no recognised form for bootstrap-api-routes",
    );
  });

  it("patches the Laravel layout's User model, admin panel and providers as well", () => {
    const plan = planScaffoldPatches(
      { "bootstrap/app.php": OLD_BOOTSTRAP, "routes/console.php": CONSOLE },
      { storageLayout: "laravel", graphql: true },
    );
    expect(plan.failures).toEqual([
      "app/Models/User.php is missing",
      "app/Providers/Filament/AdminPanelProvider.php is missing",
      "bootstrap/providers.php is missing",
    ]);
    expect(plan.patches.map((p) => p.name)).toContain("bootstrap-graphql");
  });
});

describe("compareVersions", () => {
  it("orders by number, not by text", () => {
    expect(["0.10.0", "0.2.0", "0.2.0-beta.1", "1.0.0"].sort(compareVersions)).toEqual([
      "0.2.0-beta.1",
      "0.2.0",
      "0.10.0",
      "1.0.0",
    ]);
  });
});

describe("changelogBetween", () => {
  const changelog = `# Changelog

## [Unreleased]

## [0.3.0] - 2027-01-10

Third.

## [0.2.0] - 2027-01-03

Second.

## [0.1.0] - 2026-12-12

First.
`;

  it("keeps the releases after the app's version up to camis's, newest first", () => {
    expect(changelogBetween(changelog, "0.1.0", "0.3.0")).toBe(
      "## [0.3.0] - 2027-01-10\n\nThird.\n\n## [0.2.0] - 2027-01-03\n\nSecond.",
    );
  });

  it("is empty when the app is current", () => {
    expect(changelogBetween(changelog, "0.3.0", "0.3.0")).toBe("");
  });
});

describe("lineDiff", () => {
  it("marks the lines a patch adds and removes", () => {
    expect(lineDiff("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual(["- b", "+ B", "+ d"]);
  });
});

const CONFIG = JSON.stringify({
  ir: "camis.json",
  targets: [{ target: "filament", out: "app", apiStyle: "strapi", storageLayout: "strapi" }],
});

const fakeIo = (files: Record<string, string>, porcelain = "") => {
  const written: Record<string, string> = {};
  const lines: string[] = [];
  const execs: string[] = [];
  const io: Io = {
    readFile: (p) =>
      p in written
        ? Promise.resolve(written[p]!)
        : p in files
          ? Promise.resolve(files[p]!)
          : Promise.reject(new Error(`ENOENT ${p}`)),
    writeFile: (p, c) => {
      written[p] = c;
      return Promise.resolve();
    },
    materialize: () => Promise.resolve(),
    mirror: () => Promise.resolve(NOTHING_MIRRORED),
    makeDir: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    exec: (cmd, args) => {
      execs.push([cmd, ...args].join(" "));
      return Promise.resolve(0);
    },
    capture: (cmd, args) =>
      Promise.resolve(
        cmd === "git" && args[0] === "status"
          ? { code: 0, stdout: porcelain }
          : { code: 0, stdout: "" },
      ),
    out: (l) => lines.push(l),
    cwd: "/proj",
  };
  return { io, written, lines, execs };
};

const APP_FILES = {
  "/proj/camis.config.json": CONFIG,
  "/proj/app/bootstrap/app.php": OLD_BOOTSTRAP,
  "/proj/app/routes/console.php": CONSOLE,
  "/proj/app/composer.json": JSON.stringify({ require: {} }),
};

/** What an app on Laravel storage has besides. */
const LARAVEL_FILES = {
  "/proj/app/app/Models/User.php":
    "<?php\nclass User extends Authenticatable\n{\n    use HasFactory, Notifiable;\n}\n",
  "/proj/app/app/Providers/Filament/AdminPanelProvider.php": "<?php\n            ->login()\n",
  "/proj/app/bootstrap/providers.php":
    "<?php\n\nreturn [\n    App\\Providers\\Filament\\AdminPanelProvider::class,\n];\n",
};

describe("upgradeCommand", () => {
  const build = () => Promise.resolve(0);

  it("refuses to start on a working tree with changes, which would leave nothing to roll back to", async () => {
    const { io, written, lines } = fakeIo(APP_FILES, " M app/bootstrap/app.php\n");
    expect(await upgradeCommand("camis.config.json", io, { version: "0.2.0", build })).toBe(1);
    expect(written).toEqual({});
    expect(lines.join("\n")).toContain("commit or stash");
  });

  it("shows what it would change and writes nothing with --dry", async () => {
    const { io, written, lines } = fakeIo(APP_FILES);
    expect(
      await upgradeCommand("camis.config.json", io, { version: "0.2.0", build, dry: true }),
    ).toBe(0);
    expect(written).toEqual({});
    const out = lines.join("\n");
    expect(out).toContain(
      "would patch app/bootstrap/app.php (bootstrap-endpoint-cors, bootstrap-http-security, bootstrap-early)",
    );
    expect(out).toContain(
      "+         if (class_exists(\\App\\Http\\Middleware\\CamisSecurityHeaders::class)) {",
    );
  });

  it("patches, rebuilds and records the camis version that built the app", async () => {
    let built = 0;
    const { io, written, lines } = fakeIo(APP_FILES);
    const code = await upgradeCommand("camis.config.json", io, {
      version: "0.2.0",
      build: () => {
        built++;
        return Promise.resolve(0);
      },
    });
    expect(code).toBe(0);
    expect(built).toBe(1);
    expect(written["/proj/app/bootstrap/app.php"]).toContain("CamisSecurityHeaders");
    expect(JSON.parse(written["/proj/app/.camis/version.json"] ?? "{}")).toEqual({
      camis: "0.2.0",
    });
    expect(lines.join("\n")).toContain("php artisan migrate");
  });

  // Laravel's other migrations would make tables of its own among Strapi's.
  it("migrates the cache tables alone on Strapi's storage", async () => {
    const migrate = [
      "artisan",
      "migrate",
      "--force",
      "--path=database/migrations/0001_01_01_000001_create_cache_table.php",
    ];
    const printed = fakeIo(APP_FILES);
    await upgradeCommand("camis.config.json", printed.io, { version: "0.2.0", build });
    expect(printed.lines).toContain(`  next, in app: php ${migrate.join(" ")}`);
    const { io } = fakeIo(APP_FILES);
    const ran: string[][] = [];
    io.exec = (cmd, args) => {
      if (cmd === "php") ran.push(args);
      return Promise.resolve(0);
    };
    await upgradeCommand("camis.config.json", io, { version: "0.2.0", build, migrate: true });
    expect(ran).toEqual([migrate]);
  });

  describe("a project's own migrations", () => {
    const STOCK = [
      "0001_01_01_000000_create_users_table.php",
      "0001_01_01_000001_create_cache_table.php",
      "0001_01_01_000002_create_jobs_table.php",
    ];
    const OWN = ["2026_03_01_000000_add_audits.php", "2026_02_01_000000_create_audits_table.php"];
    const upgrade = async (
      files: string[],
      { migrate, exit = 0, config = CONFIG }: { migrate: boolean; exit?: number; config?: string },
    ): Promise<string[]> => {
      const { io, lines } = fakeIo({
        ...APP_FILES,
        ...LARAVEL_FILES,
        "/proj/camis.config.json": config,
      });
      io.list = (dir) => Promise.resolve(dir === "/proj/app/database/migrations" ? files : []);
      io.exec = (cmd) => Promise.resolve(cmd === "php" ? exit : 0);
      await upgradeCommand("camis.config.json", io, { version: "0.2.0", build, migrate });
      return lines;
    };
    const named = (lines: string[]): string[] =>
      lines.filter((line) => /own migrations|audits/.test(line));
    const NAMED = [
      "⚠ app: the project's own migrations are not run by this command. Run each that the database has not had, in app:",
      "    php artisan migrate --force --path=database/migrations/2026_02_01_000000_create_audits_table.php",
      "    php artisan migrate --force --path=database/migrations/2026_03_01_000000_add_audits.php",
    ];

    it.each([true, false])(
      "are named on Strapi's storage, each with its command (--migrate: %s)",
      async (migrate) => {
        const files = [...OWN, ".gitkeep", ...STOCK];
        expect(named(await upgrade(files, { migrate }))).toEqual(NAMED);
      },
    );
    it("are quoted where a shell would read the name as more than one word", async () => {
      const files = ["2026_01_01_000000_audits (copy).php", "2026_01_02_000000_audits$(id);id.php"];
      expect(named(await upgrade(files, { migrate: true })).slice(1)).toEqual([
        '    php artisan migrate --force "--path=database/migrations/2026_01_01_000000_audits (copy).php"',
        '    php artisan migrate --force "--path=database/migrations/2026_01_02_000000_audits\\$(id);id.php"',
      ]);
    });
    it("leave out a file Laravel does not take for one, which has no underscore", async () => {
      expect(named(await upgrade([...OWN, "audits.php"], { migrate: true }))).toEqual(NAMED);
    });
    it("are named where the cache tables' migration fails too", async () => {
      expect(named(await upgrade(OWN, { migrate: true, exit: 1 }))).toEqual(NAMED);
    });
    it("are not mentioned where there are none, or no folder of them", async () => {
      expect(named(await upgrade(STOCK, { migrate: true }))).toEqual([]);
      const { io, lines } = fakeIo(APP_FILES);
      io.list = () => Promise.reject(Object.assign(new Error("no folder"), { code: "ENOENT" }));
      expect(await upgradeCommand("camis.config.json", io, { version: "0.2.0", build })).toBe(0);
      expect(named(lines)).toEqual([]);
    });
    it("are not mentioned on Laravel storage, whose migrate runs them", async () => {
      const config = CONFIG.replace('storageLayout":"strapi"', 'storageLayout":"laravel"');
      expect(config).not.toBe(CONFIG);
      const lines = await upgrade(OWN, { migrate: false, config });
      expect(lines).toContain("  next, in app: php artisan migrate");
      expect(named(lines)).toEqual([]);
    });
  });

  it("names the rollback when the build fails after files were written, and records no version", async () => {
    const { io, written, lines } = fakeIo(APP_FILES);
    const code = await upgradeCommand("camis.config.json", io, {
      version: "0.2.0",
      build: () => Promise.resolve(1),
    });
    expect(code).toBe(1);
    expect(written["/proj/app/.camis/version.json"]).toBeUndefined();
    expect(lines.join("\n")).toContain("git checkout -- . && git clean -fd");
  });

  it("starts an app with no record from --from, as one pinned to a camis commit", async () => {
    const { io, lines } = fakeIo({
      ...APP_FILES,
      "/camis/CHANGELOG.md":
        "## [0.2.0] - 2027-01-03\n\nSecond.\n\n## [0.1.0] - 2026-12-12\n\nFirst.\n",
    });
    await upgradeCommand("camis.config.json", io, {
      version: "0.2.0",
      build,
      dry: true,
      from: "0.1.0",
      changelog: "/camis/CHANGELOG.md",
    });
    const out = lines.join("\n");
    expect(out).toContain("app: 0.1.0 → 0.2.0");
    expect(out).toContain("Second.");
    expect(out).not.toContain("First.");
  });

  it("adds the composer packages the app's target needs", async () => {
    const config = JSON.stringify({
      ir: "camis.json",
      targets: [
        {
          target: "filament",
          out: "app",
          apiStyle: "strapi",
          storageLayout: "strapi",
          graphql: true,
        },
      ],
    });
    const { io, execs } = fakeIo({ ...APP_FILES, "/proj/camis.config.json": config });
    await upgradeCommand("camis.config.json", io, { version: "0.2.0", build });
    expect(execs).toContain("composer require webonyx/graphql-php:^15.19 --no-interaction");
  });
});
