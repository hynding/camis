// Generates a Strapi project, boots it and sends updates of one entry together with its deletion,
// many times over: the server goes on answering (issue #165). An update whose entry another request
// deleted meanwhile still emits its event once it commits; before 5.59, Strapi handled no failure
// of that event, and Node.js ended the process, so any user who may update and delete an entry
// could stop the server. PostgreSQL shows an update such a deletion; SQLite, which runs one
// transaction at a time, and MySQL at repeatable read hide it.
//
// CI installs the project with npm. Offline, CAMIS_STRAPI_NODE_MODULES names an installed
// node_modules to link instead; CAMIS_SMOKE_PORT is the port to serve on (1337 by default).
// It runs on SQLite, or on the server CAMIS_SMOKE_POSTGRES_URL or CAMIS_SMOKE_MYSQL_URL names, in
// an empty database.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "@camis/adapter-kernel";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "../src/generate";
import { stopProcessGroup } from "./stop-process-group";

const PORT = process.env.CAMIS_SMOKE_PORT ?? "1337";
const BASE = `http://127.0.0.1:${PORT}`;
const POSTGRES = process.env.CAMIS_SMOKE_POSTGRES_URL;
const MYSQL = process.env.CAMIS_SMOKE_MYSQL_URL;
const ROUNDS = 200;

const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Property",
        kind: "collection",
        names: { plural: "Properties" },
        fields: [{ type: "string", name: "name", required: true }],
      },
    ],
    components: [],
  },
  roles: [
    {
      name: "authenticated",
      grants: [{ contentType: "Property", actions: ["create", "read", "update", "delete"] }],
    },
  ],
};

const call = async (
  method: string,
  path: string,
  token: string | undefined,
  body?: unknown,
): Promise<{ status: number; body: unknown }> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
};

/** The database's own connection, where the generated configuration takes SQLite alone. */
const useDatabase = (dir: string): void => {
  const url = POSTGRES ?? MYSQL;
  if (url === undefined) return;
  const { hostname, port, username, password, pathname } = new URL(url);
  const connection = {
    host: hostname,
    port: Number(port),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: pathname.slice(1),
  };
  const client = POSTGRES === undefined ? "mysql" : "postgres";
  // MySQL 8 signs in with a key that mysql2 fetches over a connection without TLS only when told.
  if (client === "mysql") Object.assign(connection, { allowPublicKeyRetrieval: true });
  writeFileSync(
    join(dir, "config", "database.ts"),
    `export default { connection: ${JSON.stringify({ client, connection })} };\n`,
  );
};

const pollUntilUp = async (proc: ChildProcess, timeoutMs: number): Promise<void> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs && proc.exitCode === null) {
    try {
      if ((await fetch(`${BASE}/_health`)).status === 204) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Strapi did not answer GET /_health");
};

/** Strapi reads an updated entry for its event only when something listens: a webhook does. */
const listen = async (): Promise<void> => {
  const admin = await call("POST", "/admin/register-admin", undefined, {
    firstname: "Ada",
    lastname: "Admin",
    email: "admin@example.test",
    password: "Passw0rd!camis",
  });
  const { token } = (admin.body as { data: { token: string } }).data;
  const { status, body } = await call("POST", "/admin/webhooks", token, {
    name: "updates",
    // Nobody answers there: a delivery fails, which Strapi logs.
    url: "https://webhook.example.test/",
    headers: {},
    events: ["entry.update"],
  });
  if (status !== 201) throw new Error(`webhook: ${status} ${JSON.stringify(body)}`);
};

const race = async (): Promise<void> => {
  const registered = await call("POST", "/api/auth/local/register", undefined, {
    username: "racer",
    email: "racer@example.test",
    password: "Passw0rd!camis",
  });
  const { jwt } = registered.body as { jwt?: string };
  if (jwt === undefined) throw new Error(`register: ${JSON.stringify(registered)}`);
  const answers: Record<number, number> = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const created = await call("POST", "/api/properties", jwt, { data: { name: `p${round}` } });
    const { documentId } = (created.body as { data: { documentId: string } }).data;
    const path = `/api/properties/${documentId}`;
    const update = (name: string) => call("PUT", path, jwt, { data: { name } });
    // The deletion a little later each round, over the few milliseconds an update takes.
    const remove = new Promise((r) => setTimeout(r, round % 12)).then(() =>
      call("DELETE", path, jwt),
    );
    for (const { status } of await Promise.all([update("a"), remove, update("b")]))
      answers[status] = (answers[status] ?? 0) + 1;
    const left = await call("GET", path, jwt);
    if (left.status !== 404) throw new Error(`round ${round}: the entry is still there`);
  }
  console.log(`${ROUNDS} rounds answered`, answers);
  const failed = Object.keys(answers).filter((status) => Number(status) >= 500);
  // A deadlock MySQL or PostgreSQL resolves by refusing one of the writes is not what this checks.
  if (failed.length > 0) console.log(`answers of 500 and above: ${failed.join(", ")}`);
};

const dir = await mkdtemp(join(tmpdir(), "camis-write-race-"));
try {
  await materialize(strapiAdapter.generate(bundle, { projectName: "write-race" }), dir);
  useDatabase(dir);
  const linked = process.env.CAMIS_STRAPI_NODE_MODULES;
  if (linked !== undefined) symlinkSync(linked, join(dir, "node_modules"));
  else {
    // The drivers of the servers, which the generated project does not depend on.
    const drivers = [
      ...(POSTGRES === undefined ? [] : ["pg@^8"]),
      ...(MYSQL === undefined ? [] : ["mysql2@^3"]),
    ];
    const install = spawnSync("npm", ["install", "--no-audit", "--no-fund", ...drivers], {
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
  const proc = spawn(join(dir, "node_modules", ".bin", "strapi"), ["start"], {
    cwd: dir,
    stdio: "inherit",
    detached: true,
    env: { ...process.env, NODE_ENV: "production", PORT, STRAPI_TELEMETRY_DISABLED: "true" },
  });
  try {
    await pollUntilUp(proc, 180_000);
    await listen();
    await race();
  } catch (error) {
    const ended = proc.exitCode === null ? "" : ` (Strapi ended with code ${proc.exitCode})`;
    console.error(`WRITE RACE SMOKE FAIL: ${String(error)}${ended}`);
    process.exitCode = 1;
  } finally {
    await stopProcessGroup(proc);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
if (process.exitCode !== 1) console.log("WRITE RACE SMOKE PASS");
