// The strapi-php commit camis's recorded vectors were last verified against, and with what.
export type Toolchain = {
  php: string;
  /** The oracle's resolved Composer packages, name → version. */
  packages: Record<string, string>;
  /** The newest releases the Filament boot job would install at the time. */
  laravel: string;
  filament: string;
};

export type OracleRecord = {
  repository: string;
  branch: string;
  commit: string;
  version: string;
  verifiedOn: string;
  toolchain: Toolchain;
  /** The vector suites that passed against `commit`. */
  suites: string[];
};

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const SHA = /^[0-9a-f]{40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (error: string): Parsed<never> => ({ ok: false, error });

const parseToolchain = (value: unknown): Parsed<Toolchain> => {
  if (!isObject(value)) return fail("toolchain: expected an object");
  const { php, packages, laravel, filament } = value;
  for (const [key, field] of Object.entries({ php, laravel, filament }))
    if (typeof field !== "string") return fail(`toolchain.${key}: expected a string`);
  if (!isObject(packages)) return fail("toolchain.packages: expected an object");
  for (const [name, version] of Object.entries(packages))
    if (typeof version !== "string") return fail(`toolchain.packages.${name}: expected a string`);
  return {
    ok: true,
    value: {
      php: php as string,
      packages: packages as Record<string, string>,
      laravel: laravel as string,
      filament: filament as string,
    },
  };
};

export const parseRecord = (value: unknown): Parsed<OracleRecord> => {
  if (!isObject(value)) return fail("expected an object");
  const { repository, branch, commit, version, verifiedOn, toolchain, suites } = value;
  for (const [key, field] of Object.entries({ repository, branch, version }))
    if (typeof field !== "string" || field === "") return fail(`${key}: expected a string`);
  if (typeof commit !== "string" || !SHA.test(commit))
    return fail("commit: expected a 40-character commit sha");
  if (typeof verifiedOn !== "string" || !DAY.test(verifiedOn))
    return fail("verifiedOn: expected YYYY-MM-DD");
  const tools = parseToolchain(toolchain);
  if (!tools.ok) return tools;
  if (!Array.isArray(suites) || suites.some((s) => typeof s !== "string"))
    return fail("suites: expected a list of suite names");
  const seen = new Set<string>();
  for (const suite of suites as string[]) {
    if (seen.has(suite)) return fail(`suites: ${suite} is listed twice`);
    seen.add(suite);
  }
  return {
    ok: true,
    value: {
      repository: repository as string,
      branch: branch as string,
      commit,
      version: version as string,
      verifiedOn,
      toolchain: tools.value,
      suites: suites as string[],
    },
  };
};

const sortedObject = (value: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));

/** Stable key order and sorted lists, so a bump's diff shows only what moved. */
export const formatRecord = (record: OracleRecord): string =>
  `${JSON.stringify(
    {
      repository: record.repository,
      branch: record.branch,
      commit: record.commit,
      version: record.version,
      verifiedOn: record.verifiedOn,
      toolchain: {
        php: record.toolchain.php,
        laravel: record.toolchain.laravel,
        filament: record.toolchain.filament,
        packages: sortedObject(record.toolchain.packages),
      },
      suites: [...record.suites].sort(),
    },
    null,
    2,
  )}\n`;
