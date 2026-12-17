import { dirname, isAbsolute, join, resolve } from "node:path";
import type { StorageLayout } from "@camis/adapter-kernel";
import type { Io } from "../io";

/** Composer constraints for what the scaffold resolves at run time; each defaults to its major. */
export interface ScaffoldVersions {
  /** The laravel/laravel skeleton `composer create-project` starts from. */
  laravel?: string;
  /** filament/filament, on the Laravel storage layout. */
  filament?: string;
}

export const DEFAULT_LARAVEL = "^12";
export const DEFAULT_FILAMENT = "^5.0";

/** A composer.lock and the composer.json it was resolved from, to install the app with. */
export interface ScaffoldLock {
  lockPath: string;
  lock: string;
  manifest: string;
}

/** The packages the scaffold's steps install or run, which a lock must hold. */
export const neededPackages = (storage: StorageLayout, graphql: boolean): string[] => [
  ...(storage === "strapi"
    ? ["firebase/php-jwt", "visus/cuid2"]
    : ["filament/filament", "laravel/sanctum", "spatie/laravel-permission"]),
  ...(graphql ? ["webonyx/graphql-php"] : []),
];

const lockedNames = (lock: string): string[] | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(lock);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || !("packages" in parsed)) return undefined;
  const { packages } = parsed as { packages: unknown; "packages-dev"?: unknown };
  const dev = (parsed as { "packages-dev"?: unknown })["packages-dev"] ?? [];
  if (!Array.isArray(packages) || !Array.isArray(dev)) return undefined;
  return [...packages, ...dev]
    .map((p: unknown) =>
      typeof p === "object" && p !== null && "name" in p ? String(p.name) : undefined,
    )
    .filter((name): name is string => name !== undefined);
};

/**
 * Reads the lock a scaffold is asked to reproduce, with the composer.json beside it, and checks it
 * holds every package the scaffold needs; says why and answers undefined when it cannot be used.
 */
export const readScaffoldLock = async (
  io: Io,
  path: string,
  needed: readonly string[],
): Promise<ScaffoldLock | undefined> => {
  const lockPath = isAbsolute(path) ? path : resolve(io.cwd, path);
  let lock: string;
  try {
    lock = await io.readFile(lockPath);
  } catch {
    io.out(`✗ cannot read ${lockPath}`);
    return undefined;
  }
  const names = lockedNames(lock);
  if (names === undefined) {
    io.out(`✗ ${lockPath} is not a Composer lock file`);
    return undefined;
  }
  const manifestPath = join(dirname(lockPath), "composer.json");
  let manifest: string;
  try {
    manifest = await io.readFile(manifestPath);
  } catch {
    io.out(`✗ cannot read ${manifestPath}, which a lock is installed with`);
    return undefined;
  }
  const missing = needed.filter((name) => !names.includes(name));
  if (missing.length > 0) {
    io.out(`✗ ${lockPath} does not lock ${missing.join(", ")}, which this scaffold needs`);
    return undefined;
  }
  return { lockPath, lock, manifest };
};

/** Puts the lock and its composer.json in the app, for `composer install` to follow them. */
export const writeScaffoldLock = async (
  io: Io,
  appDir: string,
  lock: ScaffoldLock,
): Promise<void> => {
  await io.writeFile(join(appDir, "composer.json"), lock.manifest);
  await io.writeFile(join(appDir, "composer.lock"), lock.lock);
};
