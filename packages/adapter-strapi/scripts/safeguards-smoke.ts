// Generates a Strapi project whose protected folder replaces each file camis registers something
// in (src/index.ts, config/middlewares.ts, config/server.ts and the users-permissions and i18n
// extensions) with one that registers nothing of camis's, boots it on sqlite and checks over HTTP
// that what the IR states still holds (issue #156): the roles are seeded, a relation's inverse on
// the user is there, onDelete holds on an account and a locale, an account deletes itself, a
// change of its password ends its sessions, its address and sign-ins are held to camis's rules, an
// endpoint's guards answer and a scheduled task runs. In the same project, what Strapi itself
// would let through (issue #160): the Content Manager refuses a change of a read-only field and
// shows it as one, in each locale of a localized type too, a plural name with a space is served, a pattern names characters beyond U+FFFF,
// and a trimmed text is trimmed on both ways in.
//
// CI installs the project with npm. Offline, CAMIS_STRAPI_NODE_MODULES names an installed
// node_modules (Strapi 5.67 with users-permissions and better-sqlite3) to link instead, and
// CAMIS_SMOKE_PORT the port to serve on (1337 by default).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { materialize, TRIM_VECTORS } from "@camis/adapter-kernel";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "../src/generate";
import { stopProcessGroup } from "./stop-process-group";

const PORT = process.env.CAMIS_SMOKE_PORT ?? "1337";
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = "Passw0rd!camis";
const ORIGIN = "https://form.example";

const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "User",
        kind: "collection",
        builtin: "user",
        fields: [
          { type: "string", name: "username", required: true, unique: true },
          { type: "email", name: "email", required: true, unique: true },
        ],
      },
      {
        name: "Device",
        kind: "collection",
        // A display name, whose space Strapi refuses in a pluralName.
        names: { plural: "Field Devices" },
        fields: [
          { type: "string", name: "title", required: true, trim: true, pattern: "^[a-z ]+$" },
          { type: "string", name: "apiKey", names: { api: "api_key" }, writable: false },
          { type: "string", name: "serial", writable: "create" },
          { type: "string", name: "mood", pattern: "^[😀-😎]+$" },
          { type: "text", name: "note", trim: true, maxLength: 4 },
          { type: "component", name: "links", component: "Link", repeatable: true },
        ],
      },
      {
        name: "Loan",
        kind: "collection",
        fields: [
          { type: "string", name: "item" },
          {
            type: "relation",
            name: "borrower",
            relationKind: "manyToOne",
            target: "User",
            inverse: "loans",
            onDelete: "restrict",
          },
        ],
      },
      {
        name: "Shelf",
        kind: "collection",
        names: { plural: "Shelves" },
        options: { localized: true },
        fields: [{ type: "string", name: "name" }],
      },
      {
        name: "Page",
        kind: "collection",
        options: { localized: true },
        fields: [
          { type: "string", name: "name" },
          { type: "string", name: "reference", writable: "create", required: true },
          { type: "string", name: "serial", writable: "create", localized: false },
          { type: "string", name: "token", writable: false, localized: false },
        ],
      },
      {
        name: "Banner",
        kind: "single",
        options: { localized: true },
        fields: [
          { type: "string", name: "name" },
          { type: "string", name: "motto", writable: "create" },
          { type: "string", name: "domain", writable: "create", localized: false },
        ],
      },
      {
        name: "Crate",
        kind: "collection",
        fields: [
          { type: "string", name: "label" },
          {
            type: "relation",
            name: "shelf",
            relationKind: "manyToOne",
            target: "Shelf",
            onDelete: "restrict",
          },
        ],
      },
    ],
    components: [
      { name: "Link", fields: [{ type: "string", name: "label", trim: true, required: true }] },
    ],
    endpoints: [
      {
        name: "DevicePing",
        contentType: "Device",
        method: "POST",
        path: "/field-devices/ping",
        public: true,
        throttle: { perMinute: 2 },
        crossOrigin: { headers: ["Content-Type"] },
      },
    ],
    schedules: [{ name: "Tick", cron: "* * * * *" }],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        { contentType: "Device", actions: ["create", "read", "update"] },
        { contentType: "Loan", actions: ["create", "read", "delete"] },
        { contentType: "Shelf", actions: ["create", "read", "update"] },
        { contentType: "Crate", actions: ["create", "read"] },
        { contentType: "Page", actions: ["create", "read", "update"] },
        { contentType: "Banner", actions: ["read", "update"] },
      ],
    },
  ],
};

/** A project's own copies: what Strapi's own starter has, and a trace of having run. */
const PROTECTED: Record<string, string> = {
  "src/index.ts": `import { writeFileSync } from "node:fs";
export default {
  register() {},
  bootstrap() { writeFileSync("own-bootstrap", ""); },
};
`,
  "config/middlewares.ts": `export default [
  "strapi::logger", "strapi::errors", "strapi::security", "strapi::cors", "strapi::query",
  "strapi::body", "strapi::session", "strapi::favicon", "strapi::public",
];
`,
  "config/server.ts": `export default ({ env }) => ({
  host: env("HOST", "0.0.0.0"),
  port: env.int("PORT", 1337),
  app: { keys: env.array("APP_KEYS") },
  cron: { enabled: true, tasks: {} },
});
`,
  "src/extensions/users-permissions/strapi-server.ts": "export default (plugin) => plugin;\n",
  "src/extensions/i18n/strapi-server.ts": "export default (plugin) => plugin;\n",
  // The schedule's own code, which leaves a trace.
  "src/cron/tick.ts": `import { writeFileSync } from "node:fs";
export default async (): Promise<void> => writeFileSync("ticked", "");
`,
};

interface Response {
  status: number;
  headers: Headers;
  body: unknown;
}

const call = async (
  method: string,
  path: string,
  token?: string,
  data?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, body };
};

const failures: string[] = [];
const check = (what: string, ok: boolean, detail: unknown): void => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(`${what}: ${JSON.stringify(detail)}`);
};

type Entry = Record<string, unknown> & { documentId: string };
const entryOf = (r: Response): Entry | undefined => (r.body as { data?: Entry } | null)?.data;
const messageOf = (r: Response): string =>
  (r.body as { error?: { message?: string } } | null)?.error?.message ?? "";
const invalid = (r: Response, field: string): boolean =>
  r.status === 400 &&
  JSON.stringify((r.body as { error?: { details?: unknown } }).error?.details).includes(field);

interface Database {
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    all(...args: unknown[]): Record<string, unknown>[];
  };
  close(): void;
}

/** Rows of the project's database, or a write to it. */
const sql = (dir: string, statement: string, ...args: unknown[]): Record<string, unknown>[] => {
  const Sqlite = createRequire(join(dir, "package.json"))("better-sqlite3") as new (
    file: string,
  ) => Database;
  const db = new Sqlite(join(dir, ".tmp", "data.db"));
  try {
    if (/^select/i.test(statement)) return db.prepare(statement).all(...args);
    db.prepare(statement).run(...args);
    return [];
  } finally {
    db.close();
  }
};

const register = async (name: string) => {
  const r = await call("POST", "/api/auth/local/register", undefined, {
    username: name,
    email: `${name}@example.test`,
    password: PASSWORD,
  });
  const body = r.body as { jwt?: string; user?: { id: number } };
  if (r.status !== 200 || body.jwt === undefined)
    throw new Error(`register ${name}: ${JSON.stringify(r)}`);
  return { jwt: body.jwt, id: body.user!.id };
};

const created = async (path: string, token: string, data: object): Promise<Entry> => {
  const r = await call("POST", `/api/${path}`, token, { data });
  const entry = entryOf(r);
  if (r.status !== 201 || entry === undefined)
    throw new Error(`create ${path}: ${JSON.stringify(r)}`);
  return entry;
};

/** The protected copies keep nothing of camis's; the project still does it. */
const registrations = async (dir: string, admin: string): Promise<void> => {
  check("the project's own bootstrap ran", existsSync(join(dir, "own-bootstrap")), dir);
  const guest = await call("GET", "/api/field-devices");
  check("src/index.ts: a guest reads no devices (403)", guest.status === 403, guest);
  const member = await register("member");
  const read = await call("GET", "/api/field-devices", member.jwt);
  check("src/index.ts: the authenticated role reads them (200)", read.status === 200, read);

  const loan = await created("loans", member.jwt, { item: "drill", borrower: member.id });
  const held = sql(dir, "SELECT * FROM loans_borrower_lnk WHERE user_id = ?", member.id);
  check("users-permissions: the loan's inverse on the user is kept", held.length === 1, held);
  const refused = await call("DELETE", "/api/users/me", member.jwt, { password: PASSWORD });
  check(
    "users-permissions: DELETE /api/users/me of an account a loan names is refused (409)",
    refused.status === 409 && messageOf(refused).includes("other entries link to it"),
    refused,
  );
  await call("DELETE", `/api/loans/${loan.documentId}`, member.jwt);
  const deleted = await call("DELETE", "/api/users/me", member.jwt, { password: PASSWORD });
  check(
    "users-permissions: once returned, the account deletes itself",
    deleted.status === 200 &&
      sql(dir, "SELECT id FROM up_users WHERE id = ?", member.id).length === 0,
    deleted,
  );

  const french = await call("POST", "/i18n/locales", admin, {
    name: "French (fr)",
    code: "fr",
    isDefault: false,
  });
  const keeper = await register("keeper");
  const shelf = await created("shelves?locale=fr", keeper.jwt, { name: "Chêne" });
  await created("crates", keeper.jwt, {
    label: "figs",
    shelf: { documentId: shelf.documentId, locale: "fr" },
  });
  const locale = await call("DELETE", `/i18n/locales/${(french.body as { id: number }).id}`, admin);
  check(
    "i18n: deleting a locale is refused (409) while a crate links to an entry in it",
    locale.status === 409,
    locale,
  );

  const ping = (headers: Record<string, string> = {}) =>
    call("POST", "/api/field-devices/ping", undefined, {}, headers);
  const preflight = await call("OPTIONS", "/api/field-devices/ping", undefined, undefined, {
    origin: ORIGIN,
    "access-control-request-method": "POST",
    "access-control-request-headers": "content-type",
  });
  check(
    "config/middlewares.ts: the endpoint answers a preflight for any origin, without credentials",
    preflight.headers.get("access-control-allow-origin") === "*" &&
      preflight.headers.get("access-control-allow-credentials") === null,
    [...preflight.headers],
  );
  const answers = [await ping(), await ping(), await ping()].map((r) => r.status);
  check(
    "config/middlewares.ts: the endpoint refuses a third request in a minute (429)",
    answers.join() === "200,200,429",
    answers,
  );
};

const USERS = "/content-manager/collection-types/plugin::users-permissions.user";

/** What the protected users-permissions extension leaves out of every project's accounts (#159). */
const accounts = async (dir: string, admin: string): Promise<void> => {
  const { jwt, id } = await register("owner");
  const me = () => call("GET", "/api/users/me", jwt);
  check("users-permissions: a new account's token is taken", (await me()).status === 200, id);
  const [row] = sql(dir, "SELECT document_id FROM up_users WHERE id = ?", id);
  const changed = await call("PUT", `${USERS}/${String(row!.document_id)}`, admin, {
    password: "An0ther!camis",
  });
  const refused = await me();
  check(
    "users-permissions: an administrator's change of its password ends its sessions (401)",
    changed.status === 200 && refused.status === 401,
    [changed.status, refused],
  );
  const quoted = await call("POST", "/api/auth/local/register", undefined, {
    username: "quoted",
    email: '"a b"@[127.0.0.1]',
    password: PASSWORD,
  });
  check(
    "users-permissions: an address no mailer reads alike is refused (400)",
    quoted.status === 400 && messageOf(quoted) === "email must be a valid email",
    quoted,
  );
  const signIns: Response[] = [];
  for (let i = 0; i < 3; i += 1)
    signIns.push(
      await call("POST", "/api/auth/local", undefined, { identifier: "owner", password: "wrong" }),
    );
  check(
    "users-permissions: a third sign-in to one name in the hour is refused (429)",
    signIns.map(({ status }) => status).join() === "400,400,429" &&
      signIns[2]!.headers.get("retry-after") !== null,
    signIns,
  );
};

const DEVICES = "/content-manager/collection-types/api::device.device";

const readOnlyFields = async (dir: string, admin: string): Promise<void> => {
  const { jwt } = await register("reader");
  const device = await created("field-devices", jwt, { title: "pump", serial: "S1" });
  // The server's own write.
  sql(dir, "UPDATE devices SET api_key = 'k-1' WHERE document_id = ?", device.documentId);
  const path = `${DEVICES}/${device.documentId}`;
  const stored = () =>
    sql(dir, "SELECT title, api_key, serial FROM devices WHERE document_id = ?", device.documentId);

  for (const [key, value] of [
    ["api_key", "stolen"],
    ["api_key", null],
    ["serial", "S2"],
  ] as const) {
    const refused = await call("PUT", path, admin, { title: "valve", [key]: value });
    check(
      `the Content Manager refuses ${key}: ${JSON.stringify(value)} (400), writing nothing`,
      invalid(refused, key) && stored().every((row) => row.title === "pump"),
      [refused, stored()],
    );
  }
  const saved = await call("PUT", path, admin, { title: "valve", api_key: "k-1", serial: "S1" });
  check(
    "it saves a form that sends them back as they are",
    saved.status === 200 &&
      stored().every((r) => r.title === "valve" && r.api_key === "k-1" && r.serial === "S1"),
    [saved, stored()],
  );
  const given = await call("POST", DEVICES, admin, { title: "fan", api_key: "mine" });
  check("it refuses the key of a new device", invalid(given, "api_key"), given);
  const made = await call("POST", DEVICES, admin, { title: "fan", api_key: null, serial: "S9" });
  check("it takes a new device's serial", entryOf(made)?.serial === "S9", made);
  const form = await call(
    "GET",
    "/content-manager/content-types/api::device.device/configuration",
    admin,
  );
  const metadatas = (
    form.body as {
      data?: { contentType?: { metadatas?: Record<string, { edit?: { editable?: boolean } }> } };
    }
  ).data?.contentType?.metadatas;
  check(
    "its form shows the key as one no one edits, and the title as one they do",
    metadatas?.api_key?.edit?.editable === false && metadatas.title?.edit?.editable === true,
    form,
  );
  for (const [key, value] of [
    ["api_key", "stolen"],
    ["serial", "S2"],
  ] as const) {
    const api = await call("PUT", `/api/field-devices/${device.documentId}`, jwt, {
      data: { [key]: value },
    });
    check(
      `the content API refuses an update naming ${key} (400 Invalid key)`,
      api.status === 400 && messageOf(api) === `Invalid key ${key}`,
      api,
    );
  }
};

const PAGES = "/content-manager/collection-types/api::page.page";
const BANNER = "/content-manager/single-types/api::banner.banner";

/** The same fields where an entry has a version a locale; "fr" was added by `registrations`. */
const localizedFields = async (dir: string, admin: string): Promise<void> => {
  const { jwt } = await register("translator");
  const page = await created("pages", jwt, { name: "a", reference: "R-en", serial: "S1" });
  sql(dir, "UPDATE pages SET token = 't-1' WHERE document_id = ?", page.documentId);
  const rows = () =>
    sql(
      dir,
      "SELECT locale, name, reference, serial, token FROM pages WHERE document_id = ? AND published_at IS NOT NULL ORDER BY locale",
      page.documentId,
    );
  const english = { locale: "en", name: "a", reference: "R-en", serial: "S1", token: "t-1" };
  const french = { ...english, locale: "fr", name: "un", reference: "R-fr" };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const inFrench = `${PAGES}/${page.documentId}?locale=fr`;
  const form = { name: "un", reference: "R-fr", locale: "fr" };
  for (const [key, value] of [
    ["serial", "S2"],
    ["token", "t-2"],
  ] as const) {
    const refused = await call("PUT", inFrench, admin, { ...form, [key]: value });
    check(
      `a new locale's form may not change ${key}, which every locale shares (400)`,
      invalid(refused, key) && same(rows(), [english]),
      [refused, rows()],
    );
  }
  const shared = await call("PUT", `/api/pages/${page.documentId}?locale=fr`, jwt, {
    data: { name: "un", reference: "R-fr", serial: "S1" },
  });
  check(
    "nor may the content API's first version in a locale name it (400 Invalid key)",
    shared.status === 400 && messageOf(shared) === "Invalid key serial" && same(rows(), [english]),
    [shared, rows()],
  );
  const made = await call("PUT", `/api/pages/${page.documentId}?locale=fr`, jwt, {
    data: { name: "un", reference: "R-fr" },
  });
  check(
    "that version takes a field each locale is given its own of, as a create does",
    made.status === 200 && same(rows(), [english, french]),
    [made, rows()],
  );
  const again = await call("PUT", `/api/pages/${page.documentId}?locale=fr`, jwt, {
    data: { reference: "R-2" },
  });
  check(
    "and no other value after (400 Invalid key)",
    messageOf(again) === "Invalid key reference" && same(rows(), [english, french]),
    [again, rows()],
  );
  const other = await created("pages", jwt, { name: "b", reference: "R-en", serial: "S1" });
  sql(dir, "UPDATE pages SET token = 't-1' WHERE document_id = ?", other.documentId);
  const echoed = await call("PUT", `${PAGES}/${other.documentId}?locale=fr`, admin, {
    ...form,
    serial: "S1",
    token: "t-1",
  });
  check(
    "a new locale's form may send the shared values back as they are",
    entryOf(echoed)?.token === "t-1" && entryOf(echoed)?.reference === "R-fr",
    echoed,
  );

  // Both asked for before either is written: one gives the value, the other is refused.
  const raced = await created("pages", jwt, { name: "c", reference: "R-en" });
  const answers = await Promise.all(
    ["R-1", "R-2", "R-3", "R-4"].map((reference, at) =>
      at % 2 === 0
        ? call("PUT", `/api/pages/${raced.documentId}?locale=fr`, jwt, { data: { reference } })
        : call("PUT", `${PAGES}/${raced.documentId}?locale=fr`, admin, { locale: "fr", reference }),
    ),
  );
  const taken = answers.filter((r) => r.status === 200).map((r) => entryOf(r)?.reference);
  const held = sql(
    dir,
    "SELECT reference FROM pages WHERE document_id = ? AND locale = 'fr'",
    raced.documentId,
  );
  check(
    "of four first versions of one locale at a time, one is taken and the rest refused (400)",
    taken.length === 1 &&
      answers.every((r) => r.status === 200 || r.status === 400) &&
      held.length > 0 &&
      held.every((row) => row.reference === taken[0]),
    [answers, held],
  );

  const banner = () =>
    sql(
      dir,
      "SELECT locale, motto, domain FROM banners WHERE published_at IS NOT NULL ORDER BY locale",
    );
  const put = (data: object, query = "") => call("PUT", `/api/banner${query}`, jwt, { data });
  const first = await put({ name: "a", motto: "one", domain: "a.example" });
  const kept = { locale: "en", motto: "one", domain: "a.example" };
  check(
    "a localized single type's first update gives what is given on create",
    first.status === 200 && same(banner(), [kept]),
    [first, banner()],
  );
  for (const [data, query] of [
    [{ motto: "two" }, ""],
    [{ domain: "b.example" }, ""],
    [{ domain: "b.example" }, "?locale=fr"],
  ] as const) {
    const refused = await put(data, query);
    check(
      `and no later one ${JSON.stringify(data)}${query} (400 Invalid key)`,
      refused.status === 400 && same(banner(), [kept]),
      [refused, banner()],
    );
  }
  const manager = await call("PUT", `${BANNER}?locale=fr`, admin, {
    locale: "fr",
    domain: "b.example",
  });
  check(
    "nor may the Content Manager's form of a new locale",
    invalid(manager, "domain") && same(banner(), [kept]),
    [manager, banner()],
  );
  const second = await put({ motto: "un" }, "?locale=fr");
  check(
    "its first version in a locale takes that locale's own",
    second.status === 200 && same(banner(), [kept, { ...kept, locale: "fr", motto: "un" }]),
    [second, banner()],
  );
};

/** An editor who may change a field and not read it learns nothing of it from the answers. */
const unreadableField = async (dir: string, admin: string): Promise<void> => {
  const { jwt } = await register("prober");
  const device = await created("field-devices", jwt, { title: "pump", serial: "S1" });
  sql(dir, "UPDATE devices SET api_key = 'k-1' WHERE document_id = ?", device.documentId);
  const role = await call("POST", "/admin/roles", admin, { name: "Prober", description: "" });
  const { id } = (role.body as { data: { id: number } }).data;
  const permission = (action: string, fields: string[]) => ({
    action: `plugin::content-manager.explorer.${action}`,
    subject: "api::device.device",
    properties: { fields },
    conditions: [],
  });
  await call("PUT", `/admin/roles/${id}/permissions`, admin, {
    permissions: [
      permission("read", ["title"]),
      permission("update", ["title", "api_key", "serial"]),
    ],
  });
  const invited = await call("POST", "/admin/users", admin, {
    firstname: "Eve",
    lastname: "Editor",
    email: "eve@example.test",
    roles: [id],
  });
  const { registrationToken } = (invited.body as { data: { registrationToken: string } }).data;
  const session = await call("POST", "/admin/register", undefined, {
    registrationToken,
    userInfo: { firstname: "Eve", lastname: "Editor", password: PASSWORD },
  });
  const token = (session.body as { data?: { token?: string } }).data?.token;
  const path = `${DEVICES}/${device.documentId}`;
  const read = await call("GET", path, token);
  const guesses = [
    await call("PUT", path, token, { serial: "S0" }),
    await call("PUT", path, token, { serial: "S1" }),
  ];
  check(
    "an editor who may not read the serial gets one answer to a wrong guess and a right one (400)",
    read.status === 200 &&
      !("serial" in (entryOf(read) ?? {})) &&
      guesses.every((r) => invalid(r, "serial")),
    [read, guesses],
  );
  // Strapi shows it a non-writable attribute all the same, and its form sends that back.
  const shown = entryOf(read);
  const saved = await call("PUT", path, token, { ...shown, title: "valve" });
  check(
    "and saves the form they are shown",
    entryOf(saved)?.title === "valve" && shown?.api_key === "k-1",
    saved,
  );
};

const texts = async (admin: string): Promise<void> => {
  const { jwt } = await register("writer");
  const send = (data: object) => call("POST", "/api/field-devices", jwt, { data });
  const smile = await send({ title: "a", mood: "😀😎" });
  check("a pattern names characters beyond U+FFFF", entryOf(smile)?.mood === "😀😎", smile);
  for (const mood of ["😏", "a", "\ud83d"]) {
    const other = await send({ title: "a", mood });
    check(`and refuses ${JSON.stringify(mood)}`, invalid(other, "mood"), other);
  }

  const given = "\u00a0\u200b pump station \ufeff\u3000";
  const links = [{ label: " spec\u2060" }];
  const api = await call("POST", "/api/field-devices?populate=links", jwt, {
    data: { title: given, note: " 1234 ", links },
  });
  const manager = await call("POST", DEVICES, admin, { title: given, note: " 1234 ", links });
  for (const [way, r] of [
    ["the content API", api],
    ["the Content Manager", manager],
  ] as const) {
    const entry = entryOf(r);
    check(
      `${way} trims a text before its pattern and its length are checked, in a component too`,
      entry?.title === "pump station" &&
        entry.note === "1234" &&
        (entry.links as { label: string }[])[0]?.label === "spec",
      r,
    );
  }
  const blank = await send({ title: " \u200b " });
  check("a blank text is none where one is required", invalid(blank, "title"), blank);
  const empty = await send({ title: "a", note: " \u00a0" });
  check("and null where none is", empty.status === 201 && entryOf(empty)?.note === null, empty);
  const wrong: unknown[] = [];
  for (const vector of TRIM_VECTORS.filter((v) => (v.kept ?? "").length <= 4)) {
    const r = await send({ title: "a", note: vector.given });
    if (r.status !== 201 || entryOf(r)?.note !== vector.kept) wrong.push([vector, r]);
  }
  check("each vector that fits keeps what every target keeps", wrong.length === 0, wrong);

  const init = await call("GET", "/content-manager/init", admin);
  const { contentTypes = [] } = (
    init.body as { data?: { contentTypes?: { uid: string; attributes: Record<string, object> }[] } }
  ).data!;
  const attributes = contentTypes.find((ct) => ct.uid === "api::device.device")?.attributes;
  check(
    "the admin form is given no check of a trimmed text that must not run on it as typed",
    attributes !== undefined &&
      !("regex" in attributes.title!) &&
      !("maxLength" in attributes.note!) &&
      "regex" in attributes.mood!,
    attributes,
  );
};

const scheduled = async (dir: string): Promise<void> => {
  const ticked = join(dir, "ticked");
  for (let waited = 0; waited < 75 && !existsSync(ticked); waited++)
    await new Promise((r) => setTimeout(r, 1000));
  check("config/server.ts: the scheduled task runs", existsSync(ticked), dir);
};

const pollUntilUp = async (proc: ChildProcess, timeoutMs: number): Promise<boolean> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs && proc.exitCode === null) {
    try {
      const { status } = await fetch(`${BASE}/_health`);
      if (status === 204) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};

const result = strapiAdapter.generate(bundle, {
  projectName: "safeguards",
  protectedPaths: Object.keys(PROTECTED),
});
const errors = result.gaps.gaps.filter((g) => g.severity === "error");
check("the fixture generates with no error gap", errors.length === 0, errors);
const dir = await mkdtemp(join(tmpdir(), "camis-safeguards-"));
try {
  await materialize(result, dir);
  // The CLI lays the protected folder over the generated project.
  for (const [path, content] of Object.entries(PROTECTED)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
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
  // Its own process group, so teardown reaches whatever Strapi forks.
  const proc: ChildProcess = spawn(join(dir, "node_modules", ".bin", "strapi"), ["start"], {
    cwd: dir,
    stdio: "inherit",
    detached: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT,
      STRAPI_TELEMETRY_DISABLED: "true",
      CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR: "2",
    },
  });
  try {
    if (!(await pollUntilUp(proc, 180_000))) failures.push("Strapi did not answer GET /_health");
    else {
      const admin = await call("POST", "/admin/register-admin", undefined, {
        firstname: "Ada",
        lastname: "Admin",
        email: "admin@example.test",
        password: PASSWORD,
      });
      const token = (admin.body as { data?: { token?: string } } | null)?.data?.token;
      if (token === undefined) throw new Error(`register-admin: ${JSON.stringify(admin)}`);
      await registrations(dir, token);
      await accounts(dir, token);
      await readOnlyFields(dir, token);
      await localizedFields(dir, token);
      await unreadableField(dir, token);
      await texts(token);
      await scheduled(dir);
    }
  } catch (error) {
    failures.push(String(error));
  } finally {
    await stopProcessGroup(proc);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`SAFEGUARDS SMOKE FAIL:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("SAFEGUARDS SMOKE PASS");
