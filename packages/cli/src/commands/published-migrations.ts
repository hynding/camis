import { join } from "node:path";
import type { Io } from "../io";

const DIRECTORY = "database/migrations";

/**
 * The migrations the scaffold's artisan commands publish, each by the name it is given here: they
 * are published under the time they are, and `migrate` knows a migration by its name, so an app
 * scaffolded anew on each deployment would create its tables again. After every create migration of
 * camis's (0001_01_02, 0001_01_03), none of which needs them, and before the first a project of its
 * own dates; camis's that alter the roles are 9999_12_31.
 */
const FIXED_NAMES: ReadonlyMap<string, string> = new Map(
  ["create_personal_access_tokens_table", "create_permission_tables"].map((name, ordinal) => [
    name,
    `0001_01_04_${String(ordinal).padStart(6, "0")}_${name}`,
  ]),
);

const METHOD = /^( *)public function (?:up|down)\(\)(?:: void)?\s*\{\r?\n/gm;

/**
 * Have the migration do nothing, up or down, in a database that ran it under another name: that of
 * the build before it, from before the names were fixed. Its tables are there and hold rows, which
 * undoing this one must not take. Undefined where the source has not one `up` and one `down`.
 */
const passedOver = (source: string, name: string): string | undefined => {
  if ([...source.matchAll(METHOD)].length !== 2) return undefined;
  return source.replace(
    METHOD,
    (
      opening: string,
      indent: string,
    ) => `${opening}${indent}    // camis: run already, under the name an earlier build gave it.
${indent}    if (array_filter(app('migration.repository')->getRan(), fn (string $ran): bool => $ran !== basename(__FILE__, '.php') && str_ends_with($ran, '_${name}')) !== []) {
${indent}        return;
${indent}    }

`,
  );
};

/** Gives the published migrations their fixed names; returns what is wrong, if anything. */
export const fixPublishedMigrations = async (
  appDir: string,
  io: Io,
): Promise<string | undefined> => {
  const dir = join(appDir, DIRECTORY);
  const files = await io.list(dir);
  for (const [name, fixed] of FIXED_NAMES) {
    const published = files.filter((file) => file.endsWith(`_${name}.php`));
    if (published.length !== 1)
      return `expected one published migration ${name} in ${dir}, found ${published.length}`;
    const from = join(dir, published[0]!);
    const patched = passedOver(await io.readFile(from), name);
    if (patched === undefined)
      return `could not patch ${from}: not one \`up\` and one \`down\` method as Laravel's migrations have`;
    await io.writeFile(join(dir, `${fixed}.php`), patched);
    await io.remove(from);
  }
  return undefined;
};
