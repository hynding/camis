// Generates a Strapi project whose admin roles hold a type that keeps locales, boots it again and
// again, and reads the roles' permissions back: each boot leaves the same ones, Strapi's cleanup of
// permissions without fields or locales removes none (issue #165), a database an earlier camis
// seeded comes to the same, and an administrator of such a role does in the Content Manager what
// the IR grants in every locale, and no more.
//
// CI installs the project with npm. Offline, CAMIS_STRAPI_NODE_MODULES names an installed
// node_modules to link instead; CAMIS_SMOKE_PORT is the port to serve on (1337 by default).
// It runs on SQLite, or on the server CAMIS_SMOKE_POSTGRES_URL or CAMIS_SMOKE_MYSQL_URL names, in
// an empty database.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, openSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { materialize } from "@camis/adapter-kernel";
import type { ContentType } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "../src/generate";
import { stopProcessGroup } from "./stop-process-group";

const PORT = process.env.CAMIS_SMOKE_PORT ?? "1337";
const BASE = `http://127.0.0.1:${PORT}`;
const POSTGRES = process.env.CAMIS_SMOKE_POSTGRES_URL;
const MYSQL = process.env.CAMIS_SMOKE_MYSQL_URL;
const PASSWORD = "Passw0rd!camis";
const SEEDS = "plugin_camis_seeded-admin-permissions";

const fields: ContentType["fields"] = [
  { type: "string", name: "title" },
  { type: "text", name: "body" },
  { type: "component", name: "seo", component: "Seo" },
];
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Article",
        kind: "collection",
        options: { localized: true, draftPublish: true },
        fields,
      },
      { name: "Memo", kind: "collection", fields },
      { name: "Ledger", kind: "collection", options: { localized: true }, fields },
      {
        name: "Front",
        kind: "single",
        options: { localized: true, draftPublish: true },
        fields,
      },
    ],
    components: [
      {
        name: "Seo",
        fields: [
          { type: "string", name: "heading" },
          { type: "string", name: "summary" },
        ],
      },
    ],
  },
  roles: [
    {
      name: "publisher",
      grants: ["Article", "Memo"].map((contentType) => ({
        contentType,
        actions: ["create", "read", "update", "delete", "publish"],
      })),
    },
    {
      name: "titler",
      grants: ["Article", "Memo"].map((contentType) => ({
        contentType,
        actions: ["read"],
        fieldRules: [
          { field: "title", access: "write" },
          { field: "seo", access: "write" },
        ],
      })),
    },
    {
      // Reads and writes a title alone, and may do the rest with the entry it is on.
      name: "captioner",
      grants: ["Article", "Front"].map((contentType) => ({
        contentType,
        actions: ["publish", "delete"],
        fieldRules: [
          { field: "title", access: "read" },
          { field: "title", access: "write" },
        ],
      })),
    },
  ],
};
const ARTICLES = "/content-manager/collection-types/api::article.article";
const FRONT = "/content-manager/single-types/api::front.front";

const failures: string[] = [];
const check = (what: string, holds: boolean, detail?: unknown): void => {
  console.log(`${holds ? "ok  " : "FAIL"} ${what}`);
  if (!holds) failures.push(`${what}: ${JSON.stringify(detail)}`);
};

interface Answer {
  status: number;
  body: { data?: Row; error?: unknown; results?: Row[] } & Row;
}
type Row = Record<string, unknown>;

const call = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<Answer> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text === "" ? {} : JSON.parse(text)) as Answer["body"] };
};

const connection = (dir: string): Row => {
  const url = POSTGRES ?? MYSQL;
  if (url === undefined)
    return {
      client: "better-sqlite3",
      connection: { filename: join(dir, ".tmp", "data.db") },
      useNullAsDefault: true,
    };
  const { hostname, port, username, password, pathname } = new URL(url);
  return {
    client: POSTGRES === undefined ? "mysql2" : "pg",
    connection: {
      host: hostname,
      port: Number(port),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: pathname.slice(1),
      // MySQL 8 signs in with a key that mysql2 fetches over a connection without TLS only when told.
      ...(POSTGRES === undefined ? { allowPublicKeyRetrieval: true } : {}),
    },
  };
};

/** The database's own connection, where the generated configuration takes SQLite alone. */
const useDatabase = (dir: string): void => {
  if (POSTGRES === undefined && MYSQL === undefined) return;
  const config = {
    ...connection(dir),
    client: POSTGRES === undefined ? "mysql" : "postgres",
  };
  writeFileSync(
    join(dir, "config", "database.ts"),
    `export default { connection: ${JSON.stringify(config)} };\n`,
  );
};

interface Knex {
  (table: string): {
    where(where: Row): {
      select(...columns: string[]): Promise<Row[]>;
      update(data: Row): Promise<unknown>;
    };
  };
  raw(sql: string): Promise<unknown>;
  destroy(): Promise<void>;
}

/** Work on the database while no server runs. */
const inDatabase = async <T>(dir: string, work: (db: Knex) => Promise<T>): Promise<T> => {
  const knex = createRequire(join(dir, "package.json"))("knex") as (config: Row) => Knex;
  const db = knex(connection(dir));
  try {
    return await work(db);
  } finally {
    await db.destroy();
  }
};

const parsed = (value: unknown): unknown =>
  typeof value === "string" ? (JSON.parse(value) as unknown) : value;

interface Held {
  id: number;
  action: string;
  subject: string | null;
  properties: { fields?: string[]; locales?: string[] };
  conditions: unknown;
}

/** The permissions of an admin role. */
const heldBy = async (db: Knex, role: string): Promise<Held[]> => {
  const [record] = await db("admin_roles").where({ name: role }).select("id");
  const links = await db("admin_permissions_role_lnk")
    .where({ role_id: record!.id })
    .select("permission_id");
  const ids = new Set(links.map((link) => link.permission_id));
  const rows = await db("admin_permissions")
    .where({})
    .select("id", "action", "subject", "properties", "conditions");
  return rows
    .filter(({ id }) => ids.has(id))
    .map((row) => ({
      ...row,
      properties: parsed(row.properties),
      conditions: parsed(row.conditions),
    })) as unknown as Held[];
};

const NAMES = bundle.roles.map(({ name }) => name);

/** What every role holds, its rows' ids aside. */
const permissions = (dir: string): Promise<Record<string, string[]>> =>
  inDatabase(dir, async (db) => {
    const all: Record<string, string[]> = {};
    for (const name of NAMES)
      all[name] = (await heldBy(db, name))
        .map(({ action, subject, properties, conditions }) =>
          JSON.stringify([action, subject, properties, conditions]),
        )
        .sort();
    return all;
  });

/** The rows, and the record of them, that a camis from before these properties seeded. */
const asSeededBefore = (dir: string, roles: { name: string; permissions: Row[] }[]) =>
  inDatabase(dir, async (db) => {
    const seeds: Record<string, string[]> = {};
    for (const { name, permissions } of roles) {
      seeds[name] = [];
      const rows = await heldBy(db, name);
      for (const { action, subject, properties = {}, conditions = [] } of permissions) {
        const [field] = (properties as Held["properties"]).fields ?? [];
        const row = rows.find(
          (r) =>
            r.action === action &&
            r.subject === subject &&
            (field === undefined || r.properties.fields?.[0]?.split(".")[0] === field),
        );
        if (row === undefined) throw new Error(`${name} holds no ${action} on ${subject}`);
        await db("admin_permissions")
          .where({ id: row.id })
          .update({ properties: JSON.stringify(properties) });
        seeds[name].push(JSON.stringify([action, subject, properties, conditions]));
      }
    }
    await db("strapi_core_store_settings")
      .where({ key: SEEDS })
      .update({ value: JSON.stringify(seeds) });
  });

/** Boots the project, works against it and answers what it logged. */
const booted = async (dir: string, work: () => Promise<void> = async () => {}): Promise<string> => {
  const path = join(dir, "strapi.log");
  const log = openSync(path, "w");
  const proc: ChildProcess = spawn(join(dir, "node_modules", ".bin", "strapi"), ["start"], {
    cwd: dir,
    stdio: ["ignore", log, "inherit"],
    detached: true,
    env: { ...process.env, NODE_ENV: "production", PORT, STRAPI_TELEMETRY_DISABLED: "true" },
  });
  try {
    const start = Date.now();
    for (;;) {
      const up = await fetch(`${BASE}/_health`).then(
        ({ status }) => status === 204,
        () => false,
      );
      if (up) break;
      if (proc.exitCode !== null || Date.now() - start > 180_000)
        throw new Error(`Strapi did not answer GET /_health: ${readFileSync(path, "utf8")}`);
      await new Promise((r) => setTimeout(r, 500));
    }
    await work();
  } finally {
    await stopProcessGroup(proc);
    closeSync(log);
  }
  return readFileSync(path, "utf8");
};

const signIn = async (email: string): Promise<string> => {
  const { body } = await call("POST", "/admin/login", undefined, { email, password: PASSWORD });
  return (body.data as { token: string }).token;
};

/** The project's administrators, one of each role, and a second locale. */
const setUp = async (): Promise<void> => {
  const person = { firstname: "Ada", lastname: "Admin", email: "admin@example.test" };
  await call("POST", "/admin/register-admin", undefined, { ...person, password: PASSWORD });
  const token = await signIn(person.email);
  const locale = { code: "fr", name: "French", isDefault: false };
  const added = await call("POST", "/i18n/locales", token, locale);
  if (added.status >= 400) throw new Error(`locale: ${JSON.stringify(added)}`);
  const roles = (await call("GET", "/admin/roles", token)).body.data as unknown as Row[];
  for (const name of NAMES) {
    const user = { firstname: name, lastname: "Admin", email: `${name}@example.test` };
    const role = roles.find((r) => r.name === name)!;
    const invited = await call("POST", "/admin/users", token, { ...user, roles: [role.id] });
    const { registrationToken } = invited.body.data as { registrationToken: string };
    const registered = await call("POST", "/admin/register", undefined, {
      registrationToken,
      userInfo: { firstname: name, lastname: "Admin", password: PASSWORD },
    });
    if (registered.status !== 200) throw new Error(`${name}: ${JSON.stringify(registered)}`);
  }
};

const SECRET = "for others";
/** An entry of which a captioner may read the title alone. */
const guarded = { title: "t", body: SECRET, seo: { heading: SECRET, summary: SECRET } };
const PLACE = ["createdAt", "documentId", "id", "locale", "publishedAt", "status", "updatedAt"];

/** What the Content Manager tells of an entry's other locales, whatever is asked of it. */
const tellsOfLocales = async (admin: string): Promise<void> => {
  const captioner = await signIn("captioner@example.test");
  const answers = async (
    what: string,
    asked: Promise<Answer>,
    { of }: { of?: string } = {},
  ): Promise<Answer> => {
    const answer = await asked;
    const entry = (answer.body.data ?? answer.body.results?.[0] ?? {}) as Row;
    const others = (entry.localizations ?? []) as Row[];
    check(
      `one that may read a title alone reads no more in the answer to ${what}`,
      answer.status < 300 &&
        !JSON.stringify(answer.body).includes(SECRET) &&
        others.every((other) => Object.keys(other).every((key) => PLACE.includes(key))) &&
        (of === undefined ||
          others.some((other) => other.locale === of && typeof other.id === "number")),
      answer,
    );
    return answer;
  };
  const both = [
    ["en", "fr"],
    ["fr", "en"],
  ] as const;
  const made = await call("POST", `${ARTICLES}?locale=en`, admin, guarded);
  const id = String(made.body.data?.documentId);
  await call("PUT", `${ARTICLES}/${id}?locale=fr`, admin, guarded);
  const entries = [
    { type: "an article", at: `${ARTICLES}/${id}`, save: "PUT" },
    { type: "a single type", at: FRONT, save: "PUT" },
  ];
  for (const locale of ["en", "fr"]) await call("PUT", `${FRONT}?locale=${locale}`, admin, guarded);
  for (const { type, at, save } of entries) {
    for (const [locale, other] of both) {
      const asked = (path: string, body: unknown = {}) =>
        call("POST", `${at}/actions/${path}?locale=${locale}`, captioner, body);
      const told = { of: other };
      // An answer about a published entry tells of its published locales.
      await call("POST", `${at}/actions/publish?locale=${other}`, admin, guarded);
      const read = call("GET", `${at}?locale=${locale}`, captioner);
      await answers(`a read of ${type} in ${locale}`, read, told);
      const written = call(save, `${at}?locale=${locale}`, captioner, { title: "mine" });
      const { body } = await answers(`a save of ${type} in ${locale}`, written, told);
      check("and has its own title", body.data?.title === "mine", body);
      await answers(`its publication`, asked("publish", { title: "mine" }), told);
      await answers(`a discard of its draft`, asked("discard"), told);
      await answers(`its withdrawal`, asked("unpublish"), told);
    }
    // Saved by whom may read it all, the entry is whole and its other locale told of alike.
    const own = await call("PUT", `${at}?locale=en`, admin, guarded);
    const others = own.body.data?.localizations as Row[] | undefined;
    check(
      `an administrator's save of ${type} answers the entry whole, and where its locales are`,
      own.body.data?.body === SECRET && others?.length === 1 && others[0]!.status === "draft",
      own,
    );
  }
  const listed = call("GET", `${ARTICLES}?locale=en`, captioner);
  await answers("a list", listed, { of: "fr" });
  const bulk = (action: string) =>
    call("POST", `${ARTICLES}/actions/${action}?locale=en`, captioner, {
      documentIds: [id],
      locale: "en",
    });
  await answers("a check of many before their publication", bulk("bulkFindForValidation"));
  await answers("a publication of many", bulk("bulkPublish"));
  await answers("a withdrawal of many", bulk("bulkUnpublish"));
  await answers(
    "a new article",
    call("POST", `${ARTICLES}?locale=en`, captioner, { title: "new" }),
  );
  await answers(
    "a copy",
    call("POST", `${ARTICLES}/clone/${id}?locale=en`, captioner, { title: "copy" }),
  );
  const alone = await call("POST", `${ARTICLES}?locale=en`, admin, guarded);
  const added = `${ARTICLES}/${String(alone.body.data?.documentId)}?locale=fr`;
  await answers("a locale added", call("PUT", added, captioner, { title: "mien" }), { of: "en" });
  await answers("a deletion", call("DELETE", `${ARTICLES}/${id}?locale=en`, captioner));
  // Left as it was found, for the next time.
  const left = await call("GET", `${ARTICLES}?locale=*`, admin);
  for (const documentId of new Set(left.body.results!.map((row) => String(row.documentId))))
    await call("DELETE", `${ARTICLES}/${documentId}?locale=*`, admin);
};

const all = { title: "t", body: "b", seo: { heading: "h", summary: "s" } };

/** What each role does on the type that keeps locales, in each of them. */
const administers = async (): Promise<void> => {
  const publisher = await signIn("publisher@example.test");
  const titler = await signIn("titler@example.test");
  for (const locale of ["en", "fr"]) {
    const at = `?locale=${locale}`;
    const made = await call("POST", `${ARTICLES}${at}`, publisher, all);
    const id = String(made.body.data?.documentId);
    check(
      `a role that may, creates an article in ${locale}, every field of it`,
      made.status === 201 &&
        made.body.data?.body === "b" &&
        (made.body.data.seo as Row | null)?.summary === "s",
      made,
    );
    const listed = await call("GET", `${ARTICLES}${at}`, publisher);
    check(`and lists it`, listed.body.results?.length === 1, listed);
    const seen = await call("GET", `${ARTICLES}/${id}${at}`, titler);
    check(`one that may read it, does`, seen.status === 200 && seen.body.data?.body === "b", seen);
    // Its field rules let it write these two alone: Strapi leaves another field out, or refuses it.
    const titled = await call("PUT", `${ARTICLES}/${id}${at}`, titler, {
      title: "retitled",
      seo: { heading: "h2", summary: "s2" },
    });
    const { title, seo } = (titled.body.data ?? {}) as { title?: string; seo?: Row };
    check(
      `one that may write its title and seo, does`,
      titled.status === 200 && title === "retitled" && seo?.heading === "h2",
      titled,
    );
    await call("PUT", `${ARTICLES}/${id}${at}`, titler, { title: "again", body: "intruder" });
    const after = await call("GET", `${ARTICLES}/${id}${at}`, publisher);
    check(`and no other field`, after.body.data?.body === "b", after);
    const denied = [
      await call("POST", `${ARTICLES}/${id}/actions/publish${at}`, titler, all),
      await call("DELETE", `${ARTICLES}/${id}${at}`, titler),
    ];
    check(
      `nor publishes or deletes it`,
      denied.every(({ status }) => status === 403),
      denied,
    );
    const published = await call("POST", `${ARTICLES}/${id}/actions/publish${at}`, publisher, all);
    check(`the first publishes it`, published.status === 200, published);
    const deleted = await call("DELETE", `${ARTICLES}/${id}${at}`, publisher);
    check(`and deletes it`, deleted.status === 200, deleted);
  }
  const ledger = "/content-manager/collection-types/api::ledger.ledger";
  const kept = [await call("GET", ledger, publisher), await call("POST", ledger, publisher, all)];
  check(
    "a type the IR grants the role nothing on stays closed to it",
    kept.every(({ status }) => status === 403),
    kept,
  );
  await tellsOfLocales(await signIn("admin@example.test"));
};

const quiet = (when: string, log: string): void => {
  const lines = log
    .split("\n")
    .filter((line) => /Removed \d+ stored admin|camis: admin/.test(line));
  check(`${when} removes and questions no permission`, lines.length === 0, lines);
};

const dir = await mkdtemp(join(tmpdir(), "camis-admin-roles-"));
try {
  const result = strapiAdapter.generate(bundle, { projectName: "admin-roles" });
  const roles = JSON.parse(
    result.files.find(({ path }) => path === "src/permissions/roles.json")!.content,
  ) as { name: string; permissions: Row[] }[];
  await materialize(result, dir);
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

  quiet("the first boot", await booted(dir, setUp));
  quiet("the second boot", await booted(dir, administers));
  const second = await permissions(dir);
  const articles = second.publisher!.filter((row) => row.includes("api::article"));
  check("the role holds each action on the type", articles.length === 5, second);
  quiet("a third", await booted(dir));
  const third = await permissions(dir);
  check("and leaves what the second did", isDeepStrictEqual(third, second), { second, third });

  await asSeededBefore(dir, roles);
  quiet("the first boot of an upgraded project", await booted(dir));
  const upgraded = await permissions(dir);
  check("which holds what a new one does", isDeepStrictEqual(upgraded, second), {
    second,
    upgraded,
  });
  quiet("its next", await booted(dir, administers));
  const later = await permissions(dir);
  check("which it leaves", isDeepStrictEqual(later, second), { second, later });
} catch (error) {
  failures.push(String(error));
} finally {
  await rm(dir, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`ADMIN ROLES SMOKE FAIL:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("ADMIN ROLES SMOKE PASS");
