// What a replay ran with, kept in the record so a failure can be traced to strapi-php, PHP or the
// Laravel and Filament releases camis's boot job would install that day.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Toolchain } from "../src/record";

type Installed =
  | { packages?: { name: string; version: string }[] }
  | { name: string; version: string }[];

const installedPackages = (project: string): Record<string, string> => {
  const raw = JSON.parse(
    readFileSync(join(project, "vendor/composer/installed.json"), "utf8"),
  ) as Installed;
  const list = Array.isArray(raw) ? raw : (raw.packages ?? []);
  return Object.fromEntries(
    list
      .filter((p) => p.name !== "hynding/strapi-php")
      .map((p) => [p.name, p.version.replace(/^v/, "")]),
  );
};

type Packagist = { packages: Record<string, { version: string }[]> };

/** The newest stable release of a package within a major, from Packagist; "unknown" offline. */
const newestRelease = async (name: string, major: number): Promise<string> => {
  try {
    const response = await fetch(`https://repo.packagist.org/p2/${name}.json`);
    const body = (await response.json()) as Packagist;
    const versions = (body.packages[name] ?? []).map((p) => p.version.replace(/^v/, ""));
    return (
      versions.find((v) => /^\d+\.\d+\.\d+$/.test(v) && v.startsWith(`${major}.`)) ?? "unknown"
    );
  } catch {
    return "unknown";
  }
};

export const readToolchain = async (project: string): Promise<Toolchain> => ({
  php: execFileSync("php", ["-r", "echo PHP_VERSION;"], { encoding: "utf8" }).trim(),
  packages: installedPackages(project),
  // The majors the Filament boot job installs: Laravel 12, Filament ^5.
  laravel: await newestRelease("laravel/framework", 12),
  filament: await newestRelease("filament/filament", 5),
});
