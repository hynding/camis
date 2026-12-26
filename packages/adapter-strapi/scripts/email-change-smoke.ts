// Generates the Strapi project of accounts.emailChange, boots it, and sends it EMAIL_CHANGE_VECTORS
// over HTTP: the requests, answers and mails the Filament target's EmailChangeTest runs too (phase
// 118, #162). Then what only a booted Strapi shows: the rows an administrator sees, the endpoints'
// throttle, a race of confirmations, the daily sweep beside a scheduled task of the project's own,
// what a webhook is told (at the port after the server's), and a log without an address or a code.
//
// CI installs the project with npm, on SQLite. Offline, CAMIS_STRAPI_NODE_MODULES names an
// installed node_modules to link instead; CAMIS_SMOKE_PORT is the port to serve on (1337 by
// default), and CAMIS_SMOKE_POSTGRES_URL a PostgreSQL database to run on (its tables are dropped;
// node_modules must hold pg).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  EMAIL_CHANGE_PASSWORD,
  EMAIL_CHANGE_VECTORS,
  EMAIL_CHANGE_VECTORS_BUNDLE,
  EMAIL_CHANGE_VECTORS_URL,
  endpointThrottleEnv,
  materialize,
  type EmailChangeStep,
} from "@camis/adapter-kernel";
import { EMAIL_CHANGE_ENDPOINTS, EMAIL_CHANGE_MAILS } from "@camis/ir-schema";
import { strapiAdapter } from "../src/generate";
import { stopProcessGroup } from "./stop-process-group";

const PORT = process.env.CAMIS_SMOKE_PORT ?? "1337";
const BASE = `http://127.0.0.1:${PORT}`;
const POSTGRES = process.env.CAMIS_SMOKE_POSTGRES_URL;
const MAILS = "mails.log";
const LOG = "strapi.log";

interface Answer {
  status: number;
  body: unknown;
  headers: Headers;
}
interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}
interface Knex {
  raw(sql: string, bindings?: unknown[]): Promise<unknown>;
  destroy(): Promise<void>;
}

const UID = "api::email-change.email-change";
const TYPE = `/content-manager/collection-types/${UID}`;

const failures: string[] = [];
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) return void console.log(`ok   ${what}`);
  console.log(`FAIL ${what}`);
  failures.push(`${what}: ${JSON.stringify(detail)}`);
};

const call = async (
  method: string,
  path: string,
  data?: unknown,
  token?: string,
): Promise<Answer> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(data === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text === "" ? null : (JSON.parse(text) as unknown),
    headers: res.headers,
  };
};

const at = (value: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (from, key) => (from as Record<string, unknown> | null | undefined)?.[key],
      value,
    );

const mailsOf = (dir: string): Mail[] =>
  existsSync(join(dir, MAILS))
    ? readFileSync(join(dir, MAILS), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Mail)
    : [];

const kindOf = ({ subject }: Mail): string =>
  Object.entries(EMAIL_CHANGE_MAILS).find(([, mail]) => mail.subject === subject)?.[0] ?? subject;

const register = async (name: string): Promise<string> => {
  const email = name.includes("@") ? name : `${name}@camis.test`;
  const answer = await call("POST", "/api/auth/local/register", {
    username: name,
    email,
    password: EMAIL_CHANGE_PASSWORD,
  });
  const jwt = at(answer.body, "jwt");
  if (typeof jwt !== "string") throw new Error(`register ${name}: ${JSON.stringify(answer)}`);
  return jwt;
};

/** Sends each scenario's requests in order, and tells every difference of an answer or a mail. */
const runVectors = async (dir: string, db: Knex): Promise<void> => {
  for (const { name, accounts, steps } of EMAIL_CHANGE_VECTORS) {
    const sessions = new Map<string, string>();
    for (const account of accounts) sessions.set(account, await register(account));
    const kept = new Map<string, string>();
    const filled = (value: unknown): unknown =>
      value === undefined
        ? undefined
        : (JSON.parse(
            JSON.stringify(value).replace(/\{\{(\w+)\}\}/g, (_, key: string) => kept.get(key)!),
          ) as unknown);
    const differences: string[] = [];
    for (const [i, step] of steps.entries()) {
      if (step.expiresFirst !== undefined)
        await db.raw("UPDATE email_changes SET expires_at = ?", [
          POSTGRES === undefined ? Date.now() - 1000 : new Date(Date.now() - 1000),
        ]);
      const before = mailsOf(dir).length;
      const answer = await call(
        step.method,
        `/api${String(filled(step.path))}`,
        filled(step.body),
        step.as === undefined ? undefined : sessions.get(step.as),
      );
      const sent = mailsOf(dir).slice(before);
      for (const difference of [...answered(step, answer, filled), ...mailed(step, sent)])
        differences.push(`step ${i + 1} (${step.method} ${step.path}): ${difference}`);
      const code = /\?code=([A-Za-z0-9_-]{43})\n/.exec(sent.map((m) => m.text).join("\n"))?.[1];
      if (step.keepCode !== undefined) kept.set(step.keepCode, code ?? "none");
      if (step.keepId !== undefined)
        kept.set(step.keepId, String(at(answer.body, "data.0.documentId")));
      if (step.signsIn !== undefined) sessions.set(step.signsIn, String(at(answer.body, "jwt")));
    }
    check(name, differences.length === 0, differences);
  }
};

const answered = (
  { status, answer = {}, absent = [], path }: EmailChangeStep,
  got: Answer,
  filled: (value: unknown) => unknown,
): string[] => {
  const wrong = Object.entries(answer)
    .map(([key, value]) => [key, filled(value), at(got.body, key)] as const)
    .filter(([, value, actual]) =>
      value === "*" ? typeof actual !== "string" : !isDeepStrictEqual(actual, value),
    )
    .map(
      ([key, value, actual]) => `${key} is ${JSON.stringify(actual)}, not ${JSON.stringify(value)}`,
    );
  return [
    ...([status].flat().includes(got.status)
      ? []
      : [`${got.status}, not ${String(status)}: ${JSON.stringify(got.body)}`]),
    ...wrong,
    ...absent.filter((key) => at(got.body, key) !== undefined).map((key) => `${key} is answered`),
    // Strapi itself refuses a guest, before the handler.
    ...(path.startsWith("/account/") &&
    status !== 403 &&
    got.headers.get("cache-control") !== "no-store"
      ? ["a cache may keep it"]
      : []),
    ...(status === 429 && !(Number(got.headers.get("retry-after")) > 0) ? ["no Retry-After"] : []),
  ];
};

const mailed = ({ mails = [] }: EmailChangeStep, sent: Mail[]): string[] => {
  const got = sent.map((mail) => `${kindOf(mail)} to ${mail.to}`).sort();
  const wanted = mails.map(({ kind, to }) => `${kind} to ${to}`).sort();
  return [
    ...(isDeepStrictEqual(got, wanted)
      ? []
      : [`mailed ${JSON.stringify(got)}, not ${JSON.stringify(wanted)}`]),
    ...sent.flatMap((mail) => {
      const about = mails.find(({ to, kind }) => to === mail.to && kind === kindOf(mail))?.about;
      const linked = mail.text.includes(`${EMAIL_CHANGE_VECTORS_URL}?code=`);
      return [
        ...(about === undefined || mail.text.includes(about)
          ? []
          : [`${kindOf(mail)} is not about ${about}`]),
        ...(linked === (kindOf(mail) === "link") ? [] : [`${kindOf(mail)}: ${mail.text}`]),
        ...(mail.text.includes("{{") || mail.html !== undefined ? [`${mail.text} is raw`] : []),
      ];
    }),
  ];
};

/** The code in the last link mailed to an address. */
const codeMailed = (dir: string, to: string): string =>
  /\?code=(\S+)/.exec(
    mailsOf(dir).findLast((m) => m.to === to && m.text.includes("?code="))?.text ?? "",
  )?.[1] ?? "none";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Eight confirmations of one code at once, and the reads and removals of an administrator. */
const alone = async (dir: string, db: Knex): Promise<void> => {
  const jwt = await register("racer");
  await call(
    "POST",
    "/api/account/email-change",
    { email: "racer.new@camis.test", password: EMAIL_CHANGE_PASSWORD },
    jwt,
  );
  const token = codeMailed(dir, "racer.new@camis.test");
  const statuses = await Promise.all(
    Array.from({ length: 8 }, () => call("POST", "/api/account/email-change/confirm", { token })),
  );
  const won = statuses.filter(({ status }) => status === 200).length;
  check(
    "one of eight confirmations at once succeeds",
    won === 1 && statuses.every(({ status }) => [200, 400].includes(status)),
    statuses.map(({ status, body }) => [status, body]),
  );

  const admin = String(
    at(
      (
        await call("POST", "/admin/register-admin", {
          firstname: "Admin",
          lastname: "One",
          email: "admin@camis.test",
          password: "Adm1n!camis",
        })
      ).body,
      "data.token",
    ),
  );
  const user = await register("watched");
  await call(
    "POST",
    "/api/account/email-change",
    { email: "watched.new@camis.test", password: EMAIL_CHANGE_PASSWORD },
    user,
  );
  const listed = await call("GET", `${TYPE}?sort=id:DESC`, undefined, admin);
  const [row] = at(listed.body, "results") as Record<string, unknown>[];
  check(
    "an administrator sees the address and its owner",
    row?.newEmail === "watched.new@camis.test" && at(row, "owner.username") === "watched",
    listed,
  );
  const edited = await call(
    "PUT",
    `${TYPE}/${String(row?.documentId)}`,
    { newEmail: "other@camis.test" },
    admin,
  );
  check("an administrator writes no address into it", edited.status === 400, edited);
  const removed = await call("DELETE", `${TYPE}/${String(row?.documentId)}`, undefined, admin);
  check("an administrator deletes it", removed.status === 200, removed);
  await takeover(dir, db, admin);
};

/** An administrator of a role: Strapi gives the one who invites a token, which sets the password. */
const administrator = async (admin: string, role: unknown): Promise<string> => {
  const who = { firstname: "Some", lastname: "One" };
  const invited = await call(
    "POST",
    "/admin/users",
    { ...who, email: `admin${String(role)}@camis.test`, roles: [role] },
    admin,
  );
  const registered = await call("POST", "/admin/register", {
    registrationToken: at(invited.body, "data.registrationToken"),
    userInfo: { ...who, password: "Adm1n!camis" },
  });
  return String(at(registered.body, "data.token"));
};

/**
 * What the review of #162 took an account over by: an administrator of the type, and of no users,
 * makes the change of their own account another's. Neither account has a stamp.
 */
const takeover = async (dir: string, db: Knex, admin: string): Promise<void> => {
  const roles = at((await call("GET", "/admin/roles", undefined, admin)).body, "data") as {
    id: number;
    code: string;
  }[];
  for (const code of ["strapi-editor", "strapi-author"]) {
    const seeded = await administrator(admin, roles.find((role) => role.code === code)!.id);
    const read = await call("GET", TYPE, undefined, seeded);
    check(`${code} sees no change unless granted it`, read.status === 403, read);
  }
  const role = at(
    (await call("POST", "/admin/roles", { name: "Clerk", description: "" }, admin)).body,
    "data.id",
  );
  const granted = await call(
    "PUT",
    `/admin/roles/${String(role)}/permissions`,
    {
      permissions: ["create", "read", "update", "delete", "publish"].map((action) => ({
        action: `plugin::content-manager.explorer.${action}`,
        subject: UID,
        properties: ["delete", "publish"].includes(action)
          ? {}
          : { fields: ["owner", "newEmail", "expiresAt"] },
        conditions: [],
      })),
    },
    admin,
  );
  check("a role may be granted the type", granted.status === 200, granted);
  const clerk = await administrator(admin, role);

  const mallory = await register("mallory");
  await register("victim");
  const ask = { email: "mine@camis.test", password: EMAIL_CHANGE_PASSWORD };
  await call("POST", "/api/account/email-change", ask, mallory);
  const listed = await call("GET", `${TYPE}?sort=id:DESC`, undefined, clerk);
  const id = String(at(listed.body, "results.0.documentId"));
  const users = await rows(db, "SELECT id FROM up_users WHERE username = 'victim'");
  const owner = { connect: [{ id: users[0]!.id }] };
  for (const [what, method, path, body] of [
    ["edit", "PUT", `${TYPE}/${id}`, { owner }],
    ["creation", "POST", TYPE, { owner }],
    ["clone", "POST", `${TYPE}/clone/${id}`, { owner }],
    ["clone in one step", "POST", `${TYPE}/auto-clone/${id}`, {}],
  ] as const) {
    const answer = await call(method, path, body, clerk);
    check(
      `a change's ${what} in the Content Manager is refused`,
      [400, 403].includes(answer.status),
      answer,
    );
  }
  check(
    "none was written",
    (await rows(db, "SELECT id FROM email_changes WHERE new_email IS NULL")).length === 0,
  );
  // Past the server, as a data transfer writes.
  await db.raw(
    `UPDATE email_changes_owner_lnk SET user_id = ${users[0]!.id} WHERE email_change_id = (SELECT id FROM email_changes WHERE new_email = '${ask.email}')`,
  );
  const confirmed = await call("POST", "/api/account/email-change/confirm", {
    token: codeMailed(dir, ask.email),
  });
  const taken = await rows(db, `SELECT id FROM up_users WHERE email = '${ask.email}'`);
  check(
    "a change made another's changes no account",
    confirmed.status === 400 && taken.length === 0,
    confirmed,
  );
};

/** The scheduled tasks, by a route of the project's own, which runs the one it is given. */
const writeOwnCode = (dir: string): void => {
  const own = join(dir, "src/api/own-code");
  for (const kind of ["routes", "controllers"]) mkdirSync(join(own, kind), { recursive: true });
  writeFileSync(
    join(own, "routes/own-code.ts"),
    `export default {
  routes: [{ method: "POST", path: "/own-tasks/:name", handler: "own-code.run", config: { auth: false } }],
};
`,
  );
  writeFileSync(
    join(own, "controllers/own-code.ts"),
    `export default {
  async run(ctx) {
    const tasks = strapi.get("cron").jobs;
    await tasks.find(({ name }) => name === ctx.params.name)?.job.invoke();
    ctx.body = tasks.filter(({ job }) => job.nextInvocation() !== null).map(({ name }) => name);
  },
};
`,
  );
};

/** The sweep as Strapi's cron has it, whose `tasks` of the project's own run beside it. */
const sweeps = async (db: Knex, tasks: readonly string[]): Promise<void> => {
  const session = await register("swept");
  const waiting = await register("waiting");
  for (const [jwt, name] of [
    [session, "swept"],
    [waiting, "waiting"],
  ] as const)
    await call(
      "POST",
      "/api/account/email-change",
      { email: `${name}.new@camis.test`, password: EMAIL_CHANGE_PASSWORD },
      jwt,
    );
  await db.raw("UPDATE email_changes SET expires_at = ? WHERE new_email = ?", [
    POSTGRES === undefined ? Date.now() - 1000 : new Date(Date.now() - 1000),
    "swept.new@camis.test",
  ]);
  const ran = await call("POST", "/api/own-tasks/camisEmailChangeSweep", {});
  check(
    tasks.length === 0
      ? "the sweep is scheduled, though the project's cron is off"
      : "the sweep is scheduled beside the project's own task",
    isDeepStrictEqual(
      (ran.body as string[]).filter((name) => ["own", "camisEmailChangeSweep"].includes(name)),
      ["camisEmailChangeSweep", ...tasks],
    ),
    ran,
  );
  const left = await rows(db, "SELECT new_email FROM email_changes ORDER BY id DESC");
  const addresses = JSON.stringify(left);
  check(
    "it deletes the change that expired, and leaves the one that waits",
    !addresses.includes("swept.new@") && addresses.includes("waiting.new@"),
    left,
  );
};

/** What the project's webhook is told while the work runs: every event of an entry. */
const toldWhile = async (db: Knex, dir: string, work: () => Promise<void>): Promise<void> => {
  const told: string[] = [];
  const receiver = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      told.push(Buffer.concat(parts).toString("utf8"));
      res.end();
    });
  });
  const port = Number(PORT) + 1;
  await new Promise<void>((done) => receiver.listen(port, "127.0.0.1", done));
  // Written before the server starts, which reads them once; its admin takes no local address.
  const events = JSON.stringify(["entry.create", "entry.update", "entry.delete"]);
  await db.raw(
    `INSERT INTO strapi_webhooks (name, url, headers, events, enabled) VALUES ('all', 'http://127.0.0.1:${port}', '{}', '${events}', ${POSTGRES === undefined ? "1" : "true"})`,
  );
  try {
    await work();
  } finally {
    receiver.close();
  }
  const changes = told.filter((body) => body.includes(`"uid":"${UID}"`));
  const asked = mailsOf(dir).filter((mail) => mail.text.includes("?code="));
  check("a webhook is told that a change was cancelled", changes.length > 0, told);
  check(
    "a webhook is told no address nobody has proved",
    !changes.some((body) => body.includes("newEmail") || asked.some(({ to }) => body.includes(to))),
    changes,
  );
};

const throttles = async (): Promise<void> => {
  const statuses: number[] = [];
  for (let i = 0; i < 12; i += 1)
    statuses.push((await call("POST", "/api/account/email-change/confirm", { token: "x" })).status);
  check(
    "a caller confirms ten times a minute",
    isDeepStrictEqual(statuses, [...Array<number>(10).fill(400), 429, 429]),
    statuses,
  );
  const typed = await fetch(`${BASE}/api/account/email-change/confirm`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "x",
  });
  check("a body that is no JSON is refused", [415, 429].includes(typed.status), typed.status);
};

const keepsQuiet = (dir: string): void => {
  const log = readFileSync(join(dir, LOG), "utf8");
  const codes = mailsOf(dir).flatMap((m) => /\?code=(\S+)/.exec(m.text)?.[1] ?? []);
  check(
    "the log names no address",
    !log.includes("@camis.test"),
    log.split("\n").filter((line) => line.includes("@camis.test")),
  );
  check(
    "the log names no code",
    codes.length > 10 && !codes.some((code) => log.includes(code)),
    codes.length,
  );
};

const environment = (dir: string): void => {
  const env = join(dir, "config", "env", "production");
  mkdirSync(env, { recursive: true });
  const provider = join(dir, "mail-provider.js");
  writeFileSync(
    provider,
    `const { appendFileSync } = require("node:fs");
module.exports = {
  init: () => ({
    send: async ({ to, subject, text, html }) =>
      appendFileSync(${JSON.stringify(join(dir, MAILS))}, JSON.stringify({ to, subject, text, html }) + "\\n"),
  }),
};
`,
  );
  // users-permissions' limit per caller address would refuse this script's own sign-ins.
  writeFileSync(
    join(env, "plugins.ts"),
    `export default {
  "users-permissions": { config: { ratelimit: { enabled: false } } },
  email: { config: { provider: ${JSON.stringify(provider)}, settings: { defaultFrom: "site@camis.test" } } },
};
`,
  );
  writeFileSync(
    join(env, "server.ts"),
    `export default { cron: { enabled: process.env.CRON === "on", tasks: { own: { task: () => undefined, options: { rule: "0 7 * * *" } } } } };
`,
  );
  if (POSTGRES !== undefined)
    writeFileSync(
      join(dir, "config", "database.ts"),
      `export default { connection: { client: "postgres", connection: { connectionString: ${JSON.stringify(POSTGRES)} }, pool: { min: 0, max: 10 } } };\n`,
    );
};

const rows = async (db: Knex, sql: string): Promise<{ id: number }[]> => {
  const found = await db.raw(sql);
  return (Array.isArray(found) ? found : (found as { rows: unknown }).rows) as { id: number }[];
};

const connect = (dir: string): Knex => {
  const project = createRequire(join(dir, "package.json"));
  const knex = createRequire(project.resolve("@strapi/database"))("knex") as (c: unknown) => Knex;
  return knex(
    POSTGRES === undefined
      ? {
          client: "better-sqlite3",
          connection: { filename: join(dir, ".tmp", "data.db") },
          useNullAsDefault: true,
        }
      : { client: "pg", connection: POSTGRES },
  );
};

const up = async (): Promise<boolean> => {
  for (const until = Date.now() + 180_000; Date.now() < until; await wait(1000))
    if (
      await fetch(`${BASE}/_health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return true;
  return false;
};

const booted = async (
  dir: string,
  env: Record<string, string>,
  work: () => Promise<void>,
): Promise<void> => {
  const log = openSync(join(dir, LOG), "a");
  const proc = spawn(join(dir, "node_modules", ".bin", "strapi"), ["start"], {
    cwd: dir,
    stdio: ["ignore", log, "inherit"],
    detached: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT,
      STRAPI_TELEMETRY_DISABLED: "true",
      CAMIS_EMAIL_CHANGE_URL: EMAIL_CHANGE_VECTORS_URL,
      ...env,
    },
  });
  try {
    if (await up()) await work();
    else failures.push("Strapi did not answer GET /_health");
  } catch (error) {
    failures.push(String(error));
  } finally {
    await stopProcessGroup(proc);
    closeSync(log);
  }
};

// Strapi reads an email provider's name, here a path, in lower case.
const dir = join(tmpdir(), `camis-email-change-${randomBytes(6).toString("hex")}`);
await mkdir(dir);
try {
  await materialize(
    strapiAdapter.generate(EMAIL_CHANGE_VECTORS_BUNDLE, { projectName: "email-change" }),
    dir,
  );
  environment(dir);
  writeOwnCode(dir);
  const linked = process.env.CAMIS_STRAPI_NODE_MODULES;
  if (linked !== undefined) symlinkSync(linked, join(dir, "node_modules"));
  else {
    const install = spawnSync("npm", ["install", "--no-audit", "--no-fund"], {
      cwd: dir,
      stdio: "inherit",
    });
    if (install.status !== 0)
      throw new Error(`npm install failed with exit code ${install.status}`);
  }
  // The server's TypeScript alone, without the admin panel's build: the API is what is checked.
  const compiled = spawnSync(join(dir, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json"], {
    cwd: dir,
    stdio: "inherit",
  });
  if (compiled.status !== 0) throw new Error(`tsc failed with exit code ${compiled.status}`);
  const db = connect(dir);
  try {
    if (POSTGRES !== undefined) await db.raw("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    const unthrottled = Object.fromEntries(
      EMAIL_CHANGE_ENDPOINTS.map((e) => [endpointThrottleEnv(e.name), "1000"]),
    );
    for (const mode of ["legacy-support", "refresh"]) {
      console.log(`== CAMIS_JWT_MANAGEMENT=${mode}`);
      if (mode === "refresh") {
        // The scenarios' accounts begin again.
        await db.raw("DELETE FROM email_changes");
        await db.raw("DELETE FROM up_users");
      }
      const run = () =>
        booted(
          dir,
          { ...unthrottled, CAMIS_JWT_MANAGEMENT: mode, CRON: mode === "refresh" ? "on" : "off" },
          async () => {
            await runVectors(dir, db);
            if (mode === "legacy-support") await alone(dir, db);
            await sweeps(db, mode === "refresh" ? ["own"] : []);
          },
        );
      await (mode === "refresh" ? toldWhile(db, dir, run) : run());
    }
    console.log("== the endpoints' own limits");
    await booted(dir, {}, throttles);
    keepsQuiet(dir);
  } finally {
    await db.destroy();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`EMAIL CHANGE SMOKE FAIL:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("EMAIL CHANGE SMOKE PASS");
