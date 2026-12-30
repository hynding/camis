// `camis upgrade`: bring an app an older camis built up to this one. Like strapi-upgrade, it
// checks first, shows the changelog between the two versions, makes the changes an older
// `camis scaffold` did not (each patch is idempotent), adds the Composer packages the target now
// needs, rebuilds, and records the version. It runs only on a clean git tree, so the commit before
// it is always the way back.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { GenerationResult } from "@camis/adapter-kernel";
import { loadConfig, type TargetConfig } from "../config";
import type { Io } from "../io";
import { generateCommand } from "./generate";
import {
  isPatchedUserModel,
  migrateArgs,
  migrateFileArgs,
  MIGRATIONS_DIRECTORY,
  patchAdminPanelProvider,
  patchBootstrapApp,
  patchBootstrapEarly,
  patchBootstrapEndpointCors,
  patchBootstrapExceptions,
  patchBootstrapGraphql,
  patchBootstrapHttpSecurity,
  patchBootstrapMiddleware,
  patchBootstrapProviders,
  patchBootstrapTransfer,
  patchConsoleRoutes,
  patchUserModel,
  STOCK_MIGRATIONS,
} from "./scaffold";
import { shellQuoted } from "../shell-quoted";

export const VERSION_RECORD = ".camis/version.json";

type Layout = { storageLayout: "laravel" | "strapi"; graphql: boolean };

type ScaffoldPatch = {
  name: string;
  file: string;
  /** Applies to this app? */
  applies: (layout: Layout) => boolean;
  apply: (source: string) => string;
  /** Holds in the file once the patch is in, whoever made it. */
  done: (source: string) => boolean;
};

const always = (): boolean => true;
const onLayout = (storage: Layout["storageLayout"]) => (layout: Layout) =>
  layout.storageLayout === storage;
const has = (marker: string) => (source: string) => source.includes(marker);

// In `camis scaffold`'s order: a later patch may anchor on what an earlier one wrote.
const SCAFFOLD_PATCHES: ScaffoldPatch[] = [
  {
    name: "bootstrap-api-routes",
    file: "bootstrap/app.php",
    applies: onLayout("strapi"),
    apply: patchBootstrapApp,
    done: has("routes/api.php"),
  },
  {
    name: "bootstrap-errors",
    file: "bootstrap/app.php",
    applies: always,
    apply: patchBootstrapMiddleware,
    done: has("StrapiErrors::class"),
  },
  {
    name: "bootstrap-endpoint-cors",
    file: "bootstrap/app.php",
    applies: always,
    apply: patchBootstrapEndpointCors,
    done: has("StrapiEndpointCors"),
  },
  {
    name: "bootstrap-http-security",
    file: "bootstrap/app.php",
    applies: always,
    apply: patchBootstrapHttpSecurity,
    done: has("CamisSecurityHeaders"),
  },
  {
    name: "bootstrap-early",
    file: "bootstrap/app.php",
    applies: always,
    apply: patchBootstrapEarly,
    done: has("CamisBootstrap"),
  },
  {
    name: "bootstrap-sentry",
    file: "bootstrap/app.php",
    applies: always,
    apply: patchBootstrapExceptions,
    done: has("Integration::handles("),
  },
  {
    name: "bootstrap-transfer",
    file: "bootstrap/app.php",
    applies: always,
    apply: patchBootstrapTransfer,
    done: has("routes/transfer.php"),
  },
  {
    name: "bootstrap-graphql",
    file: "bootstrap/app.php",
    applies: (l) => l.graphql,
    apply: patchBootstrapGraphql,
    done: has("routes/graphql.php"),
  },
  {
    name: "console-schedule",
    file: "routes/console.php",
    applies: always,
    apply: patchConsoleRoutes,
    done: has("/schedule.php'"),
  },
  {
    name: "user-model",
    file: "app/Models/User.php",
    applies: onLayout("laravel"),
    apply: patchUserModel,
    done: isPatchedUserModel,
  },
  {
    name: "admin-panel",
    file: "app/Providers/Filament/AdminPanelProvider.php",
    applies: onLayout("laravel"),
    apply: patchAdminPanelProvider,
    done: has("->authGuard('admin')"),
  },
  {
    name: "auth-providers",
    file: "bootstrap/providers.php",
    applies: onLayout("laravel"),
    apply: patchBootstrapProviders,
    done: has("CamisAuthServiceProvider"),
  },
];

export type PlannedPatch = { name: string; file: string; before: string; after: string };
export type PatchPlan = { patches: PlannedPatch[]; failures: string[] };

/**
 * The scaffold patches an app lacks, given its files by path (relative to the app). A patch's
 * `after` is the file with it and every earlier patch of the same file in.
 */
export const planScaffoldPatches = (
  files: Record<string, string | undefined>,
  layout: Layout,
): PatchPlan => {
  const current = new Map<string, string>();
  const original = new Map<string, string>();
  const patches: PlannedPatch[] = [];
  const failures: string[] = [];
  const missing = new Set<string>();
  for (const patch of SCAFFOLD_PATCHES.filter((p) => p.applies(layout))) {
    const source = current.get(patch.file) ?? files[patch.file];
    if (source === undefined) {
      if (!missing.has(patch.file)) failures.push(`${patch.file} is missing`);
      missing.add(patch.file);
      continue;
    }
    if (!original.has(patch.file)) original.set(patch.file, source);
    const after = patch.apply(source);
    if (!patch.done(after)) {
      failures.push(`${patch.file}: no recognised form for ${patch.name}`);
      continue;
    }
    current.set(patch.file, after);
    if (after !== source)
      patches.push({
        name: patch.name,
        file: patch.file,
        before: original.get(patch.file) ?? source,
        after,
      });
  }
  return { patches, failures };
};

/** The Composer packages `camis scaffold` installs for a target, beyond Laravel's own. */
const requiredPackages = (layout: Layout): { name: string; constraint?: string }[] => [
  ...(layout.storageLayout === "strapi"
    ? [{ name: "firebase/php-jwt" }, { name: "visus/cuid2" }]
    : [{ name: "filament/filament", constraint: "^5.0" }, { name: "spatie/laravel-permission" }]),
  ...(layout.graphql ? [{ name: "webonyx/graphql-php", constraint: "^15.19" }] : []),
];

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/;

/** Semver order; a pre-release sorts before its release. Unparseable versions sort first. */
export const compareVersions = (a: string, b: string): number => {
  const pa = VERSION.exec(a);
  const pb = VERSION.exec(b);
  if (pa === null || pb === null) return pa === null ? (pb === null ? 0 : -1) : 1;
  for (const i of [1, 2, 3]) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  if (pa[4] === undefined || pb[4] === undefined)
    return pa[4] === undefined ? (pb[4] === undefined ? 0 : 1) : -1;
  return pa[4].localeCompare(pb[4], "en", { numeric: true });
};

/** The `## [x.y.z]` sections of a Keep a Changelog file after `from`, up to `to`, newest first. */
export const changelogBetween = (changelog: string, from: string, to: string): string => {
  const sections = changelog.split(/^(?=## \[)/m).filter((s) => s.startsWith("## ["));
  return sections
    .filter((section) => {
      const version = /^## \[([^\]]+)\]/.exec(section)?.[1] ?? "";
      return (
        VERSION.test(version) &&
        compareVersions(version, from) > 0 &&
        compareVersions(version, to) <= 0
      );
    })
    .map((s) => s.trim())
    .join("\n\n");
};

/** The lines one text removes and the other adds, in order; enough to read a patch. */
export const lineDiff = (before: string, after: string): string[] => {
  const a = before.split("\n");
  const b = after.split("\n");
  // Longest common subsequence: the files are small (a bootstrap file, a model).
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      out.push(`- ${a[i]}`);
      i++;
    } else {
      out.push(`+ ${b[j]}`);
      j++;
    }
  }
  return out.filter((line) => line !== "+ " && line !== "- ");
};

const ownVersion = (): string =>
  (
    JSON.parse(
      readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"),
    ) as { version: string }
  ).version;
const OWN_CHANGELOG = fileURLToPath(new URL("../../../../CHANGELOG.md", import.meta.url));

export type UpgradeOptions = {
  /** The camis version doing the upgrade; defaults to @camis/cli's. */
  version?: string;
  dry?: boolean;
  /** The version an app with no record was built by (e.g. the tag before its pinned commit). */
  from?: string;
  migrate?: boolean;
  changelog?: string;
  /** Rebuild (write) or preview (dry); defaults to `camis build` / `camis generate` with a diff. */
  build?: (write: boolean) => Promise<number>;
};

const ROLLBACK = [
  "  to undo: git checkout -- . && git clean -fd   (the tree was clean before the upgrade)",
  "  a migration that already ran: php artisan migrate:rollback --step=<n>",
];

const readOptional = (io: Io, path: string): Promise<string | undefined> =>
  io.readFile(path).catch(() => undefined);

/** `camis generate`, comparing each file with what is on disk instead of only counting them. */
const previewBuild = (configPath: string, io: Io) => (write: boolean) =>
  generateCommand(configPath, io, {
    write,
    onResult: async (target: TargetConfig, result: GenerationResult) => {
      for (const file of result.files) {
        const path = join(target.out, file.path);
        const disk = await readOptional(io, path);
        if (disk === file.content) continue;
        const changed =
          disk === undefined
            ? file.content.split("\n").length
            : lineDiff(disk, file.content).length;
        io.out(
          `  would ${disk === undefined ? "add" : "regenerate"} ${relative(io.cwd, path)} (${changed} lines)`,
        );
      }
    },
  });

/**
 * Name the migrations of the project's own: on Strapi's storage only the cache tables' is run, so
 * these are left to the operator. Which of them a database has had is not looked up.
 */
const nameOwnMigrations = async (io: Io, appDir: string): Promise<void> => {
  const files = await io.list(join(appDir, MIGRATIONS_DIRECTORY)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  const own = files
    .filter(
      (file) => file.includes("_") && file.endsWith(".php") && !STOCK_MIGRATIONS.includes(file),
    )
    .sort();
  if (own.length === 0) return;
  const name = relative(io.cwd, appDir) || ".";
  io.out(
    `⚠ ${name}: the project's own migrations are not run by this command. Run each that the database has not had, in ${name}:`,
  );
  for (const file of own) io.out(`    php ${migrateFileArgs(file).map(shellQuoted).join(" ")}`);
};

export const upgradeCommand = async (
  configPath: string,
  io: Io,
  opts: UpgradeOptions = {},
): Promise<number> => {
  const version = opts.version ?? ownVersion();
  const cfg = await loadConfig(io, configPath);
  if (!cfg.ok) {
    io.out(`✗ config: ${cfg.error}`);
    return 1;
  }
  const status = await io.capture?.("git", ["status", "--porcelain"], io.cwd);
  if (status === undefined || status.code !== 0) {
    io.out(
      "✗ not a git repository: camis upgrade needs a commit to roll back to (git init, then commit)",
    );
    return 1;
  }
  if (status.stdout.trim() !== "" && opts.dry !== true) {
    io.out(
      "✗ the working tree has changes: commit or stash them first, so the commit before the upgrade is the way back",
    );
    return 1;
  }
  const changelog = await readOptional(io, opts.changelog ?? OWN_CHANGELOG);
  const build =
    opts.build ??
    (opts.dry === true
      ? previewBuild(configPath, io)
      : (write: boolean) => generateCommand(configPath, io, { write }));
  const apps = cfg.value.targets.filter((t) => t.target === "filament");
  let wrote = false;
  const fail = (line: string): number => {
    io.out(line);
    if (wrote) for (const hint of ROLLBACK) io.out(hint);
    return 1;
  };

  for (const app of apps) {
    const name = relative(io.cwd, app.out) || ".";
    const layout: Layout = {
      storageLayout: app.storageLayout ?? "laravel",
      graphql: app.graphql === true,
    };
    const record = await readOptional(io, join(app.out, VERSION_RECORD));
    const from =
      record === undefined
        ? (opts.from ?? "unknown")
        : (JSON.parse(record) as { camis: string }).camis;
    io.out(
      `${name}: ${from} → ${version}${record === undefined && opts.from === undefined ? " (no version record: every change is checked)" : ""}`,
    );
    const notes =
      changelog === undefined
        ? ""
        : changelogBetween(changelog, from === "unknown" ? "0.0.0" : from, version);
    if (notes !== "") io.out(notes);

    const files: Record<string, string | undefined> = {};
    for (const file of new Set(SCAFFOLD_PATCHES.map((p) => p.file)))
      files[file] = await readOptional(io, join(app.out, file));
    const plan = planScaffoldPatches(files, layout);
    if (plan.failures.length > 0) return fail(`✗ ${name}: ${plan.failures.join("; ")}`);
    const byFile = new Map<string, PlannedPatch[]>();
    for (const patch of plan.patches)
      byFile.set(patch.file, [...(byFile.get(patch.file) ?? []), patch]);

    const composer = JSON.parse(
      (await readOptional(io, join(app.out, "composer.json"))) ?? "{}",
    ) as { require?: Record<string, string> };
    const missing = requiredPackages(layout).filter(
      (p) => composer.require?.[p.name] === undefined,
    );

    if (opts.dry === true) {
      for (const [file, patches] of byFile) {
        const last = patches.at(-1)!;
        io.out(
          `  would patch ${relative(io.cwd, join(app.out, file))} (${patches.map((p) => p.name).join(", ")})`,
        );
        for (const line of lineDiff(patches[0]!.before, last.after)) io.out(`    ${line}`);
      }
      for (const p of missing)
        io.out(
          `  would run: composer require ${p.name}${p.constraint === undefined ? "" : `:${p.constraint}`}`,
        );
      continue;
    }
    for (const [file, patches] of byFile) {
      await io.writeFile(join(app.out, file), patches.at(-1)!.after);
      wrote = true;
      io.out(
        `✓ patched ${relative(io.cwd, join(app.out, file))} (${patches.map((p) => p.name).join(", ")})`,
      );
    }
    for (const p of missing) {
      const args = [
        "require",
        `${p.name}${p.constraint === undefined ? "" : `:${p.constraint}`}`,
        "--no-interaction",
      ];
      wrote = true;
      if ((await io.exec("composer", args, app.out)) !== 0)
        return fail(`✗ composer ${args.join(" ")} failed`);
    }
  }

  if ((await build(opts.dry !== true)) !== 0)
    return fail("✗ the build failed; nothing was recorded");
  if (opts.dry === true) {
    io.out("dry run: nothing written. Run without --dry to apply.");
    return 0;
  }
  for (const app of apps) {
    await io.writeFile(
      join(app.out, VERSION_RECORD),
      `${JSON.stringify({ camis: version }, null, 2)}\n`,
    );
    const storage = app.storageLayout ?? "laravel";
    const migrate = migrateArgs(storage);
    let migrated = true;
    if (opts.migrate === true) {
      const args = [...new Set([...migrate, "--force"])];
      migrated = (await io.exec("php", args, app.out)) === 0;
    } else io.out(`  next, in ${relative(io.cwd, app.out) || "."}: php ${migrate.join(" ")}`);
    if (storage === "strapi") await nameOwnMigrations(io, app.out);
    if (!migrated) {
      wrote = true;
      return fail("✗ php artisan migrate failed");
    }
  }
  io.out(
    `✓ upgraded to camis ${version}. Review the diff (git diff), run the app's tests, then commit.`,
  );
  return 0;
};
