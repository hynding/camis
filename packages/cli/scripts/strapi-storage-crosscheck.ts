// Cross-backend executable oracle for the Strapi storage layout (Phase 17).
//
// Generates a Strapi project and the storage-layout Laravel app from the same IR fixture, boots
// each in turn against ONE database, and asserts that rows and JWTs written by one are read
// correctly by the other. The Laravel app is deployed as its own DEPLOY.md says, step by step, so a
// step missing there fails here. The database is a SQLite file, or the empty one
// CAMIS_CROSSCHECK_DATABASE_URL names (postgres:// or mysql://). Not a unit test: it needs npm,
// composer and PHP, so it runs only in the gated `strapi-storage-crosscheck` workflow (and by hand
// via `pnpm --filter @camis/cli crosscheck`).
//
// Every secret below is a placeholder for a throwaway temp-directory instance; nothing here ever
// touches a real .env.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filamentAdapter } from "@camis/adapter-filament";
import { materialize, mirrorProtected } from "@camis/adapter-kernel";
import { strapiAdapter } from "@camis/adapter-strapi";
// The fixture both adapters are golden-tested against. A script may reach across packages for it;
// shipping code may not.
import { storageBundle as storageFixture } from "../../adapter-filament/src/strapi-api/storage/__fixtures__/storage";
import { linkColumns, linkTable } from "../../adapter-filament/src/strapi-api/storage/names";
import type { ContentType } from "@camis/ir-schema";
import type { Io } from "../src/io";
import { scaffoldCommand } from "../src/commands/scaffold";

const STRAPI_PORT = 1447;
const PHP_PORT = 8765;
const STRAPI_URL = `http://127.0.0.1:${STRAPI_PORT}`;
const PHP_URL = `http://127.0.0.1:${PHP_PORT}`;
// Placeholder, never a real secret — but at least 32 bytes: firebase/php-jwt refuses a shorter
// HMAC key, while Strapi signs happily with any length, so a short shared secret would fail the
// PHP side alone with an undifferentiated 401.
const JWT_SECRET = "crosscheck-shared-hs256-placeholder";
const PASSWORD = "crosscheck-password";
const DATABASE_URL = process.env.CAMIS_CROSSCHECK_DATABASE_URL;
const STRAPI_BOOT_TIMEOUT_MS = 600_000;
const PHP_BOOT_TIMEOUT_MS = 60_000;

// A valid HS256 JWT signed with the wrong key — the one thing a token check must reject that a
// malformed string does not prove. Hand-rolled rather than pulling in a JWT library: the script
// only ever needs to *mis*-sign, and the emitted guard is what is under test.
const forgeJwt = (payload: Record<string, unknown>, secret: string): string => {
  const b64 = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signingInput = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}`;
  const signature = createHmac("sha256", secret).update(signingInput).digest("base64url");

  return `${signingInput}.${signature}`;
};

class CrosscheckError extends Error {
  constructor(
    message: string,
    readonly expected?: string,
    readonly actual?: string,
  ) {
    super(message);
    this.name = "CrosscheckError";
  }
}

/** A type linked to itself, whose link tables Strapi names the two sides of apart (issue #170). */
const CHAPTER: ContentType = {
  name: "Chapter",
  kind: "collection",
  fields: [
    { type: "string", name: "title", required: true },
    ...(
      [
        ["parent", "manyToOne", "sections"],
        ["follows", "oneToOne", "followedBy"],
        ["kin", "manyToMany", "kinOf"],
      ] as const
    ).map(([name, relationKind, inverse]) => ({
      type: "relation" as const,
      name,
      relationKind,
      target: "Chapter",
      inverse,
    })),
  ],
};
const storageBundle: typeof storageFixture = {
  ...storageFixture,
  document: {
    ...storageFixture.document,
    contentTypes: [...storageFixture.document.contentTypes, CHAPTER],
  },
  roles: storageFixture.roles.map((role) =>
    role.name === storageFixture.defaultRole
      ? {
          ...role,
          grants: [...role.grants, { contentType: "Chapter", actions: ["create", "read"] }],
        }
      : role,
  ),
};

const step = (line: string): void => {
  process.stdout.write(`\n=== ${line}\n`);
};
const note = (line: string): void => {
  process.stdout.write(`  · ${line}\n`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ── child processes ───────────────────────────────────────────────────────────────────────────
// `npm run develop` and `php artisan serve` both fork a worker, so signalling the process group
// is the only way to be sure the port is released; a stray Strapi would poison the next boot.
const running = new Set<ChildProcess>();

const signalGroup = (child: ChildProcess, signal: NodeJS.Signals): void => {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
};

const killAll = (): void => {
  for (const child of running) signalGroup(child, "SIGKILL");
  running.clear();
};
process.on("exit", killAll);
// Without this, Ctrl-C (or a CI job cancellation) leaves Strapi and `php artisan serve` running in
// their own detached process groups, orphaned and still holding ports 1447/8765 for the next run.
// `killAll` is idempotent (it clears `running` after signalling), so both handlers firing in any
// order — or the `finally` block's own stop() calls having already run — is harmless.
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    killAll();
    process.exit(130);
  });
}

const start = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess => {
  const child = spawn(cmd, args, { cwd, env, stdio: "inherit", detached: true });
  running.add(child);
  return child;
};

const stop = async (child: ChildProcess): Promise<void> => {
  running.delete(child);
  if (child.exitCode !== null || child.signalCode !== null) return;
  signalGroup(child, "SIGTERM");
  const closed = once(child, "close");
  const hard = setTimeout(() => signalGroup(child, "SIGKILL"), 20_000);
  await closed;
  clearTimeout(hard);
};

const exec = (cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): void => {
  note(`${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    env: env ?? process.env,
  });
  if (res.status !== 0) {
    throw new CrosscheckError(`${cmd} ${args.join(" ")} exited ${res.status ?? "on a signal"}`);
  }
};

// ── http ──────────────────────────────────────────────────────────────────────────────────────
interface Res {
  status: number;
  body: unknown;
  text: string;
}

const request = async (
  base: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<Res> => {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token !== undefined) headers["Authorization"] = `Bearer ${options.token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: res.status, body, text };
};

const expectStatus = (res: Res, status: number, what: string): Res => {
  if (res.status !== status) {
    throw new CrosscheckError(
      `${what}: expected HTTP ${status}, got ${res.status}`,
      String(status),
      `${res.status} ${res.text.slice(0, 2000)}`,
    );
  }
  return res;
};

const envelope = (res: Res, what: string): unknown => {
  if (typeof res.body !== "object" || res.body === null || !("data" in res.body)) {
    throw new CrosscheckError(`${what}: response has no "data" envelope`, "{ data: … }", res.text);
  }
  return (res.body as { data: unknown }).data;
};

const waitForHealth = async (
  url: string,
  child: ChildProcess,
  timeoutMs: number,
  label: string,
): Promise<void> => {
  const began = Date.now();
  while (Date.now() - began < timeoutMs) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new CrosscheckError(
        `${label} exited (${child.exitCode ?? child.signalCode}) before it was healthy`,
      );
    }
    try {
      const res = await fetch(url);
      if (res.status === 204) {
        note(`${label} healthy after ${Math.round((Date.now() - began) / 1000)}s`);
        return;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(2000);
  }
  throw new CrosscheckError(`${label} was not healthy within ${timeoutMs / 1000}s (${url})`);
};

// ── comparison ────────────────────────────────────────────────────────────────────────────────
// Row identity and Strapi's own bookkeeping differ between the two backends by construction; the
// *content* must not. Component rows carry their own `id`, so the same key list covers them.
const IGNORED_KEYS = new Set([
  "id",
  "documentId",
  "createdAt",
  "updatedAt",
  "publishedAt",
  "locale",
]);

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null) {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (IGNORED_KEYS.has(key)) continue;
      out[key] = canonical(source[key]);
    }
    return out;
  }
  return value;
};

const show = (value: unknown): string => JSON.stringify(canonical(value), null, 2);

const assertSame = (what: string, expected: unknown, actual: unknown): void => {
  const e = show(expected);
  const a = show(actual);
  if (e !== a) throw new CrosscheckError(`${what}: wire shapes differ`, e, a);
  note(`${what} matches`);
};

const assertEqual = (what: string, expected: unknown, actual: unknown): void => {
  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    throw new CrosscheckError(`${what}`, JSON.stringify(expected), JSON.stringify(actual));
  }
  note(`${what} ✓`);
};

// ── payloads ──────────────────────────────────────────────────────────────────────────────────
// Every optional field is filled: a null on one side and an absent key on the other is a real
// difference, and this check must not have to paper over one.
const notePayload = (
  recordId: string,
  text: string,
  occurredAt: string,
): Record<string, unknown> => ({
  recordId,
  text,
  occurredAt,
});

const rowPayloads = (userId: number): Record<string, Record<string, unknown>> => ({
  notes: { ...notePayload("n1", "written by strapi", "2026-09-08T10:00:00.000Z"), owner: userId },
  transactions: {
    recordId: "t1",
    amount: { minor: 1250, currency: "USD" },
    fee: 1.25,
    occurredOn: "2026-09-08",
    owner: userId,
  },
  "activity-sessions": {
    recordId: "s1",
    quantities: [
      { amount: 5.5, unit: "km" },
      { amount: 30.25, unit: "min" },
    ],
    owner: userId,
  },
  consumables: {
    recordId: "c1",
    facts: {
      calories: 250,
      servingSize: { amount: 1.5 },
      additional: [
        { slug: "protein", amount: 12.5 },
        { slug: "fat", amount: 3.25 },
      ],
    },
    creator: userId,
  },
});

// Components need explicit populate; relations deliberately do not — the Strapi-style wire shape
// carries a row's own scalars and components only, so populating `owner` would add a key the PHP
// serializer never emits.
// Writes Strapi's entity validator refuses. The PHP app, on the same rows, must answer each with
// the same status and error body: the required fields a note leaves out, and a recordId (unique)
// that the note Strapi wrote already holds.
const REFUSED_WRITES: Record<string, Record<string, unknown>> = {
  "a note missing its required fields": {},
  "a note taking another note's unique recordId": notePayload(
    "n1",
    "a second n1",
    "2026-09-10T09:00:00.000Z",
  ),
};

const READ_QUERY: Record<string, string> = {
  notes: "",
  transactions: "?populate[amount]=true",
  "activity-sessions": "?populate[quantities]=true",
  consumables: "?populate[facts][populate]=*",
};

// The same populate keys, as a sorted list read: the second Strapi boot checks what PHP wrote.
const LIST_QUERY: Record<string, string> = {
  notes: "?sort=recordId",
  transactions: "?populate[amount]=true&sort=recordId",
  consumables: "?populate[facts][populate]=*&sort=recordId",
};

// What the PHP app writes on its own. `owner`/`creator` are absent by design: the grant's
// `assign` fills them server-side, and a client that had to send them would prove nothing about
// the link-table write. Every component shape is covered — a flat one (Money), a nested one with
// a repeatable child (NutritionFacts) — alongside a `date`, a `dateTime` and a `bigInteger`.
const PHP_TRANSACTION_T2 = {
  recordId: "t2",
  amount: { minor: 9900, currency: "EUR" },
  fee: 2.5,
  occurredOn: "2026-09-10",
};

const PHP_CONSUMABLE_C2 = {
  recordId: "c2",
  facts: {
    calories: 410,
    servingSize: { amount: 2.25 },
    additional: [
      { slug: "carbs", amount: 44.5 },
      { slug: "fiber", amount: 6.75 },
    ],
  },
};

// A re-PUT of a row Strapi created: `StrapiComponents::apply` has to clear the whole existing
// subtree and rewrite it, so the two nutrients Strapi wrote must end up as exactly this one.
const PHP_CONSUMABLE_C1_REVISED = {
  recordId: "c1",
  facts: {
    calories: 275,
    servingSize: { amount: 1.5 },
    additional: [{ slug: "protein", amount: 13.5 }],
  },
};

// ── the shared database ───────────────────────────────────────────────────────────────────────
interface Knex {
  raw(sql: string): Promise<unknown>;
  destroy(): Promise<void>;
}

/** How each side, and this script, reach the one database. */
interface SharedDatabase {
  /** The npm package of Strapi's driver, beside the one the project has. */
  driver?: string;
  /** Knex's configuration, for Strapi's config/database.ts and for this script. */
  knex: {
    client: "sqlite" | "mysql" | "postgres";
    connection: unknown;
    useNullAsDefault?: boolean;
  };
  /** The app's .env. */
  laravel: Record<string, string>;
  /** Lists the tables, as rows of one column `name`. */
  tables: string;
}

const sharedDatabase = (file: string): SharedDatabase => {
  if (DATABASE_URL === undefined) {
    return {
      knex: { client: "sqlite", connection: { filename: file }, useNullAsDefault: true },
      laravel: { DB_CONNECTION: "sqlite", DB_DATABASE: file },
      tables: "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    };
  }
  const url = new URL(DATABASE_URL);
  const postgres = url.protocol === "postgres:";
  const [user, password] = [decodeURIComponent(url.username), decodeURIComponent(url.password)];
  const database = url.pathname.slice(1);
  const schema = postgres ? "current_schema()" : "database()";
  return {
    driver: postgres ? "pg@^8" : "mysql2@^3",
    knex: {
      client: postgres ? "postgres" : "mysql",
      connection: {
        host: url.hostname,
        port: Number(url.port),
        database,
        user,
        password,
        // MySQL 8 signs a user in by caching_sha2_password, whose first sign-in after the server
        // starts needs TLS or the server's RSA key; mysql2 3.27 no longer fetches that key unasked.
        // The CI service's certificate is self-signed, so TLS without verifying it, as a throwaway
        // database on localhost allows.
        ...(postgres ? {} : { ssl: { rejectUnauthorized: false } }),
      },
    },
    laravel: {
      DB_CONNECTION: postgres ? "pgsql" : "mysql",
      DB_HOST: url.hostname,
      DB_PORT: url.port,
      DB_DATABASE: database,
      DB_USERNAME: user,
      DB_PASSWORD: password,
    },
    tables: `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ${schema}`,
  };
};

/** The rows of a query, by the knex and the driver the Strapi project has. */
const query = async (
  strapiDir: string,
  { knex: config }: SharedDatabase,
  sql: string,
): Promise<Record<string, unknown>[]> => {
  const project = createRequire(join(strapiDir, "package.json"));
  const knex = createRequire(project.resolve("@strapi/database"))("knex") as (c: unknown) => Knex;
  const drivers = { sqlite: "better-sqlite3", mysql: "mysql2", postgres: "pg" };
  const client = drivers[config.client];
  const db = knex({ ...config, client });
  try {
    const result = await db.raw(sql);
    // SQLite answers the rows, mysql2 [rows, fields], pg { rows }.
    if (!Array.isArray(result)) return (result as { rows: Record<string, unknown>[] }).rows;
    return (client === "mysql2" ? result[0] : result) as Record<string, unknown>[];
  } finally {
    await db.destroy();
  }
};

// ── the documented deployment ─────────────────────────────────────────────────────────────────
/** The commands DEPLOY.md gives for the first deploy, in order. */
const deploySteps = (deploy: string): string[] => {
  const block = /^## First deploy$[\s\S]*?^```sh\n([\s\S]*?)^```$/m.exec(deploy)?.[1];
  if (block === undefined) throw new CrosscheckError("DEPLOY.md has no steps for the first deploy");
  return block.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
};

/** A .env with each of the values set in place of what it had. */
const withEnv = (source: string, values: Record<string, string>): string =>
  [
    ...source.split("\n").filter((line) => !(line.split("=")[0]! in values)),
    ...Object.entries(values).map(([key, value]) => `${key}=${value}`),
    "",
  ].join("\n");

// Strapi compares the tables with its types only once those have changed: a type more, on its last boot.
const withOneMoreType: typeof storageBundle = {
  ...storageBundle,
  document: {
    ...storageBundle.document,
    contentTypes: [
      ...storageBundle.document.contentTypes,
      { name: "Reminder", kind: "collection", fields: [{ type: "string", name: "title" }] },
    ],
  },
};

const main = async (): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), "camis-crosscheck-"));
  const database = sharedDatabase(join(root, "shared.db"));
  const strapiDir = join(root, "strapi");
  const phpDir = join(root, "php");
  let strapi: ChildProcess | undefined;
  let php: ChildProcess | undefined;
  let ok = false;

  const strapiEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    BROWSER: "none",
    APP_KEYS: "k1aaaaaaaaaaaaaaaaaaaa==,k2aaaaaaaaaaaaaaaaaaaa==",
    JWT_SECRET,
    ADMIN_JWT_SECRET: JWT_SECRET,
    API_TOKEN_SALT: JWT_SECRET,
    TRANSFER_TOKEN_SALT: JWT_SECRET,
    ENCRYPTION_KEY: "crosscheck-crosscheck-crosscheck-",
    HOST: "127.0.0.1",
    PORT: String(STRAPI_PORT),
  };

  const bootStrapi = async (label: string): Promise<ChildProcess> => {
    const child = start("npm", ["run", "develop"], strapiDir, strapiEnv);
    await waitForHealth(`${STRAPI_URL}/_health`, child, STRAPI_BOOT_TIMEOUT_MS, label);
    return child;
  };

  try {
    step(`workspace: ${root}`);
    const tables = async (): Promise<string[]> =>
      (await query(strapiDir, database, database.tables)).map(({ name }) => String(name)).sort();

    // ── Strapi phase ──────────────────────────────────────────────────────────────────────────
    step("generating the Strapi project");
    const generateStrapi = async (bundle: typeof storageBundle): Promise<void> => {
      await materialize(strapiAdapter.generate(bundle, { projectName: "crosscheck" }), strapiDir);
      await writeFile(
        join(strapiDir, "config/database.ts"),
        `export default () => (${JSON.stringify({ connection: database.knex })});\n`,
      );
    };
    await generateStrapi(storageBundle);
    exec("npm", ["install", "--no-audit", "--no-fund"], strapiDir);
    if (database.driver !== undefined)
      exec("npm", ["install", "--no-audit", "--no-fund", database.driver], strapiDir);

    step("booting Strapi on the shared database");
    strapi = await bootStrapi("strapi");

    step("registering alice through Strapi");
    const registered = expectStatus(
      await request(STRAPI_URL, "POST", "/api/auth/local/register", {
        body: { username: "alice", email: "alice@example.com", password: PASSWORD },
      }),
      200,
      "strapi register",
    );
    const session = registered.body as { jwt?: string; user?: { id?: number; username?: string } };
    const strapiJwt = session.jwt;
    const userId = session.user?.id;
    if (typeof strapiJwt !== "string" || typeof userId !== "number") {
      throw new CrosscheckError(
        "strapi register returned no { jwt, user.id }",
        "{ jwt, user }",
        registered.text,
      );
    }
    assertEqual("registered username", "alice", session.user?.username);

    step("creating one row of each shape through Strapi");
    const payloads = rowPayloads(userId);
    const strapiRows: Record<string, unknown> = {};
    for (const [plural, payload] of Object.entries(payloads)) {
      const created = expectStatus(
        await request(STRAPI_URL, "POST", `/api/${plural}`, {
          token: strapiJwt,
          body: { data: payload },
        }),
        201,
        `strapi create ${plural}`,
      );
      const documentId = (envelope(created, `strapi create ${plural}`) as { documentId?: string })
        .documentId;
      if (typeof documentId !== "string") {
        throw new CrosscheckError(
          `strapi create ${plural} returned no documentId`,
          "documentId",
          created.text,
        );
      }
      const read = expectStatus(
        await request(
          STRAPI_URL,
          "GET",
          `/api/${plural}/${documentId}${READ_QUERY[plural] ?? ""}`,
          {
            token: strapiJwt,
          },
        ),
        200,
        `strapi read ${plural}`,
      );
      strapiRows[plural] = envelope(read, `strapi read ${plural}`);
      note(`strapi ${plural}: ${show(strapiRows[plural])}`);
    }

    // The PHP side reads every row through an owner scope; if Strapi did not write the link row
    // the later 404 would look like a serializer fault, so prove the link exists here instead. It
    // is read from the database, not over HTTP: the authenticated role holds no user.find, so
    // Strapi's sanitizer drops a populated owner from the caller's own response.
    const links = await query(strapiDir, database, "SELECT user_id FROM notes_owner_lnk");
    assertEqual("note owner link written by strapi", userId, links[0]?.user_id);

    step("a chapter linked to others of its type is stored where linkTable and linkColumns say");
    const chapter = async (title: string, links: Record<string, string>): Promise<string> => {
      const created = await request(STRAPI_URL, "POST", "/api/chapters", {
        token: strapiJwt,
        body: { data: { title, ...links } },
      });
      expectStatus(created, 201, `strapi create chapter ${title}`);
      return (envelope(created, `chapter ${title}`) as { documentId: string }).documentId;
    };
    const first = await chapter("first", {});
    await chapter("second", { parent: first, follows: first, kin: first });
    const titles = new Map(
      (await query(strapiDir, database, "SELECT id, title FROM chapters")).map((row) => [
        Number(row.id),
        row.title,
      ]),
    );
    for (const field of CHAPTER.fields) {
      if (field.type !== "relation") continue;
      const { local, foreign, ord } = linkColumns(CHAPTER, field);
      const columns = [local, foreign, ...(ord === undefined ? [] : [ord])].join(", ");
      const rows = await query(
        strapiDir,
        database,
        `SELECT ${columns} FROM ${linkTable(CHAPTER, field.name)}`,
      );
      assertEqual(
        `chapters_${field.name}_lnk (${columns})`,
        [["second", "first"]],
        rows.map((row) => [titles.get(Number(row[local])), titles.get(Number(row[foreign]))]),
      );
    }

    step("Strapi refuses the invalid writes");
    const strapiRefusals: Record<string, { status: number; body: unknown }> = {};
    for (const [name, data] of Object.entries(REFUSED_WRITES)) {
      const refused = await request(STRAPI_URL, "POST", "/api/notes", {
        token: strapiJwt,
        body: { data },
      });
      assertEqual(`strapi refuses ${name}`, 400, refused.status);
      strapiRefusals[name] = { status: refused.status, body: refused.body };
      note(`strapi ${name}: ${show(refused.body)}`);
    }

    await stop(strapi);
    strapi = undefined;
    note("strapi stopped");

    // ── PHP phase ─────────────────────────────────────────────────────────────────────────────
    step("scaffolding the Laravel host and overlaying the generated app");
    const io: Io = {
      readFile: (p) => readFile(p, "utf8"),
      writeFile: (p, c) => writeFile(p, c),
      materialize,
      makeDir: async (p) => {
        await mkdir(p, { recursive: true });
      },
      list: (dir) => readdir(dir),
      remove: (p) => rm(p),
      mirror: mirrorProtected,
      exec: (cmd, args, cwd, env) =>
        new Promise((resolvePromise, rejectPromise) => {
          const child = spawn(cmd, args, {
            cwd,
            stdio: "inherit",
            env: { ...process.env, ...env },
          });
          child.on("error", rejectPromise);
          child.on("close", (code) => resolvePromise(code ?? 1));
        }),
      out: (l) => process.stdout.write(`${l}\n`),
      cwd: root,
    };
    const scaffolded = await scaffoldCommand("filament", phpDir, io, { storage: "strapi" });
    if (scaffolded !== 0) throw new CrosscheckError(`camis scaffold exited ${scaffolded}`);

    await materialize(
      filamentAdapter.generate(storageBundle, {
        projectName: "crosscheck",
        apiStyle: "strapi",
        storageLayout: "strapi",
      }),
      phpDir,
    );

    // The scaffold's own .env, with what DEPLOY.md has an operator set. Its database was not known
    // to the scaffold, and Laravel's default CACHE_STORE, named here, is what DEPLOY.md recommends.
    const envPath = join(phpDir, ".env");
    await writeFile(
      envPath,
      withEnv(await readFile(envPath, "utf8"), {
        APP_ENV: "production",
        APP_DEBUG: "false",
        APP_URL: PHP_URL,
        LOG_CHANNEL: "stderr",
        ...database.laravel,
        CACHE_STORE: "database",
        JWT_SECRET,
        CAMIS_AUTH_THROTTLE_PER_MINUTE: "1000",
      }),
    );
    // Deliberately not `{ ...process.env }`: Laravel's dotenv only fills in what a real
    // environment variable doesn't already override, so a stray DB_*/JWT_SECRET/APP_* in this
    // process's own environment could silently replace the .env above. PATH is
    // needed to find `php` (and anything it shells out to), HOME because PHP/Composer-installed
    // tooling expects it, TMPDIR (when set) for the same reason PHP itself may consult it.
    const phpEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
    };
    if (process.env.TMPDIR !== undefined) phpEnv.TMPDIR = process.env.TMPDIR;
    // Composer refuses its plugins to root without the last.
    phpEnv.COMPOSER_ALLOW_SUPERUSER = "1";
    const deploy = async (): Promise<void> => {
      for (const command of deploySteps(await readFile(join(phpDir, "DEPLOY.md"), "utf8")))
        exec("bash", ["-c", command], phpDir, phpEnv);
    };

    step("deploying it as DEPLOY.md says");
    const strapiTables = await tables();
    await deploy();
    const added = async (): Promise<string[]> =>
      (await tables()).filter((name) => !strapiTables.includes(name));
    const laravelTables = await added();

    step("booting the PHP app on the same database");
    const servePhp = async (): Promise<ChildProcess> => {
      const child = start(
        "php",
        ["artisan", "serve", "--host=127.0.0.1", `--port=${PHP_PORT}`],
        phpDir,
        phpEnv,
      );
      await waitForHealth(`${PHP_URL}/api/_health`, child, PHP_BOOT_TIMEOUT_MS, "php");
      return child;
    };
    const refusesWrongSignIn = async (): Promise<void> => {
      const refused = await request(PHP_URL, "POST", "/api/auth/local", {
        body: { identifier: "nobody", password: PASSWORD },
      });
      expectStatus(refused, 400, "php sign-in with a wrong identifier");
      note("php answers a wrong identifier 400 ✓");
    };
    php = await servePhp();

    step("a sign-in is counted in the database's cache");
    await refusesWrongSignIn();
    assertEqual(
      "the deployment made Laravel's cache tables alone",
      ["cache", "cache_locks", "migrations"],
      laravelTables,
    );
    const cached = () => query(strapiDir, database, "SELECT * FROM cache");
    assertEqual("the sign-in is counted there", true, (await cached()).length > 0);

    step("the Strapi JWT authenticates against the PHP app");
    const me = expectStatus(
      await request(PHP_URL, "GET", "/api/users/me", { token: strapiJwt }),
      200,
      "php /api/users/me with the strapi jwt",
    );
    assertEqual("php /api/users/me username", "alice", (me.body as { username?: string }).username);

    step("every row Strapi wrote reads back identically from PHP");
    const keys: Record<string, string> = {
      notes: "n1",
      transactions: "t1",
      "activity-sessions": "s1",
      consumables: "c1",
    };
    const phpRows: Record<string, unknown> = {};
    for (const [plural, key] of Object.entries(keys)) {
      const read = expectStatus(
        await request(PHP_URL, "GET", `/api/${plural}/${key}`, { token: strapiJwt }),
        200,
        `php read ${plural}/${key}`,
      );
      phpRows[plural] = envelope(read, `php read ${plural}/${key}`);
      assertSame(`${plural}/${key}`, strapiRows[plural], phpRows[plural]);
    }

    step("the Laravel models read a type's links to itself the way Strapi wrote them");
    const readLinks = spawnSync(
      "php",
      [
        "artisan",
        "tinker",
        "--execute",
        "$c = App\\Models\\Chapter::where('title', 'second')->first(); echo json_encode([$c->parent->first()?->title, $c->follows->first()?->title]);",
      ],
      { cwd: phpDir, env: phpEnv, encoding: "utf8" },
    );
    assertEqual(
      "second's parent and the one it follows",
      '["first","first"]',
      readLinks.stdout.trim(),
    );

    // A deep-equal comparison alone cannot catch two backends independently dropping the same
    // key: {} matches {} even though the caller sent 1250. Pin the exact literal `rowPayloads`
    // sent for transactions/t1, in the biginteger wire form (a JSON string) both sides must use.
    assertEqual(
      "transactions/t1 amount.minor",
      "1250",
      (phpRows.transactions as { amount?: { minor?: unknown } }).amount?.minor,
    );

    // A syntactically valid HS256 token for a real user, signed with a secret this app does not
    // hold. Rejecting a malformed string proves nothing; rejecting this proves the signature is
    // actually verified rather than the payload merely decoded.
    step("a JWT signed with a different secret is rejected");
    const now = Math.floor(Date.now() / 1000);
    const forged = forgeJwt(
      { id: userId, iat: now, exp: now + 3600 },
      "crosscheck-WRONG-hs256-placeholder-key",
    );
    expectStatus(
      await request(PHP_URL, "GET", "/api/users/me", { token: forged }),
      401,
      "php /api/users/me with a JWT signed by another secret",
    );
    note("php rejects a foreign-signed JWT ✓");

    step("PHP refuses the writes Strapi refused, with Strapi's errors");
    for (const [name, data] of Object.entries(REFUSED_WRITES)) {
      const refused = await request(PHP_URL, "POST", "/api/notes", {
        token: strapiJwt,
        body: { data },
      });
      assertEqual(`php refuses ${name} as strapi does`, strapiRefusals[name], {
        status: refused.status,
        body: refused.body,
      });
    }

    step("PHP writes rows of every shape and issues its own JWT");
    const phpWrites: Record<string, unknown> = {};
    const put = async (path: string, body: unknown): Promise<unknown> => {
      const res = expectStatus(
        await request(PHP_URL, "PUT", path, { token: strapiJwt, body: { data: body } }),
        200,
        `php PUT ${path}`,
      );
      const data = envelope(res, `php PUT ${path}`);
      note(`php PUT ${path}: ${show(data)}`);
      return data;
    };

    const phpNote = await put(
      "/api/notes/n2",
      notePayload("n2", "written by php", "2026-09-09T11:30:00.000Z"),
    );
    assertEqual("php note n2 recordId", "n2", (phpNote as { recordId?: string }).recordId);

    // n3 survives to the end; n2 is deleted below, so the final list proves both directions.
    phpWrites.notes = await put(
      "/api/notes/n3",
      notePayload("n3", "also written by php", "2026-09-09T12:45:00.000Z"),
    );
    phpWrites.transactions = await put("/api/transactions/t2", PHP_TRANSACTION_T2);
    phpWrites.consumables = await put("/api/consumables/c2", PHP_CONSUMABLE_C2);
    const revisedC1 = await put("/api/consumables/c1", PHP_CONSUMABLE_C1_REVISED);
    // Prove the re-PUT actually replaced the subtree before Strapi is asked to agree with it.
    const revisedFacts = (revisedC1 as { facts?: { calories?: unknown; additional?: unknown[] } })
      .facts;
    assertEqual("php consumables/c1 calories after re-PUT", 275, revisedFacts?.calories);
    assertEqual(
      "php consumables/c1 nutrient count after re-PUT",
      1,
      revisedFacts?.additional?.length,
    );

    expectStatus(
      await request(PHP_URL, "DELETE", "/api/notes/n2", { token: strapiJwt }),
      204,
      "php DELETE /api/notes/n2",
    );
    note("php deleted notes/n2 ✓");

    const login = expectStatus(
      await request(PHP_URL, "POST", "/api/auth/local", {
        body: { identifier: "alice", password: PASSWORD },
      }),
      200,
      "php POST /api/auth/local",
    );
    const phpJwt = (login.body as { jwt?: string }).jwt;
    if (typeof phpJwt !== "string") {
      throw new CrosscheckError("php login returned no jwt", "{ jwt }", login.text);
    }

    await stop(php);
    php = undefined;
    note("php stopped");
    const counts = await cached();

    // ── Strapi again, on the same file ────────────────────────────────────────────────────────
    step("re-booting Strapi on the same database, with one more type");
    await generateStrapi(withOneMoreType);
    strapi = await bootStrapi("strapi (second boot)");
    assertEqual("strapi made the new type's table", true, (await tables()).includes("reminders"));
    assertEqual(
      "strapi left Laravel's tables",
      laravelTables,
      (await added()).filter((name) => name !== "reminders"),
    );
    assertEqual("and what is in them", counts, await cached());

    step("Strapi reads back everything PHP wrote");
    const strapiList = async (plural: string): Promise<Record<string, unknown>[]> => {
      const res = expectStatus(
        await request(STRAPI_URL, "GET", `/api/${plural}${LIST_QUERY[plural] ?? ""}`, {
          token: phpJwt,
        }),
        200,
        `strapi GET /api/${plural} with the php jwt`,
      );

      return envelope(res, `strapi GET /api/${plural}`) as Record<string, unknown>[];
    };
    const byRecordId = (rows: Record<string, unknown>[], key: string): unknown => {
      const found = rows.find((r) => r.recordId === key);
      if (found === undefined) {
        throw new CrosscheckError(`strapi has no row with recordId ${key}`, key, show(rows));
      }
      return found;
    };

    // n2 was created and then deleted through PHP; n3 was created and kept. Listing exactly
    // ["n1", "n3"] proves both halves — a delete that silently did nothing would leave n2 here.
    const notes = await strapiList("notes");
    assertEqual(
      "strapi lists n1 and n3, with the PHP-deleted n2 gone",
      ["n1", "n3"],
      notes.map((n) => n.recordId),
    );
    assertSame("notes/n3 written by PHP, read by Strapi", phpWrites.notes, byRecordId(notes, "n3"));

    const transactions = await strapiList("transactions");
    assertSame(
      "transactions/t2 written by PHP, read by Strapi",
      phpWrites.transactions,
      byRecordId(transactions, "t2"),
    );

    const consumables = await strapiList("consumables");
    assertSame(
      "consumables/c2 written by PHP, read by Strapi",
      phpWrites.consumables,
      byRecordId(consumables, "c2"),
    );
    // The clear-and-rewrite: Strapi must see the revised calories and exactly the one nutrient
    // that replaced the two it wrote itself, not a merge of the two sets.
    assertSame(
      "consumables/c1 re-PUT by PHP, read by Strapi",
      revisedC1,
      byRecordId(consumables, "c1"),
    );
    const c1Facts = (
      byRecordId(consumables, "c1") as {
        facts?: { calories?: unknown; additional?: unknown[] };
      }
    ).facts;
    assertEqual("strapi consumables/c1 calories", 275, c1Facts?.calories);
    assertEqual("strapi consumables/c1 nutrient count", 1, c1Facts?.additional?.length);

    const strapiMe = expectStatus(
      await request(STRAPI_URL, "GET", "/api/users/me", { token: phpJwt }),
      200,
      "strapi GET /api/users/me with the php jwt",
    );
    assertEqual(
      "strapi /api/users/me username",
      "alice",
      (strapiMe.body as { username?: string }).username,
    );

    await stop(strapi);
    strapi = undefined;

    step("the next deployment of the PHP app, after the same steps");
    await deploy();
    php = await servePhp();
    await refusesWrongSignIn();
    expectStatus(
      await request(PHP_URL, "GET", "/api/users/me", { token: phpJwt }),
      200,
      "php /api/users/me after the next deployment",
    );
    await stop(php);
    php = undefined;

    ok = true;
    process.stdout.write("\nCROSSCHECK OK\n");
  } finally {
    if (php !== undefined) await stop(php);
    if (strapi !== undefined) await stop(strapi);
    if (ok) {
      await rm(root, { recursive: true, force: true });
    } else {
      process.stdout.write(`\nworkspace kept for inspection: ${root}\n`);
    }
  }
};

try {
  await main();
} catch (error) {
  const e = error as CrosscheckError;
  process.stderr.write(`\nCROSSCHECK FAILED: ${e.message}\n`);
  if (e.expected !== undefined) {
    process.stderr.write(
      `\n--- expected (strapi)\n${e.expected}\n\n--- actual\n${e.actual ?? ""}\n`,
    );
  }
  process.exit(1);
}
