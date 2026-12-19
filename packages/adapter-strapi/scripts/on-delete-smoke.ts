// Generates the on-delete fixture's Strapi project, boots it on sqlite and checks over HTTP that
// a relation's restrict and cascade hold on every path that deletes through Strapi: the content
// API, the Content Manager's single and bulk deletes, account deletion (DELETE /api/users/me),
// users-permissions' DELETE /api/users/:id and the Content Manager's delete of an account. The refusal is the Filament target's answer, 409
// with Strapi's error body. The unit tests run the runtime on Strapi's query engine with a stand-in
// document service; this runs it in Strapi.
//
// CI installs the project with npm. Offline, CAMIS_STRAPI_NODE_MODULES names an installed
// node_modules (Strapi 5.48 with users-permissions and better-sqlite3) to link instead, and
// CAMIS_SMOKE_PORT the port to serve on (1337 by default).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { symlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "@camis/adapter-kernel";
import type { IrBundle } from "@camis/permissions";
import { strapiAdapter } from "../src/generate";
import { onDeleteBundle } from "../src/__fixtures__/on-delete";
import { stopProcessGroup } from "./stop-process-group";

const PORT = process.env.CAMIS_SMOKE_PORT ?? "1337";
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = "Passw0rd!camis";

/** The Filament target's answer to a refused delete (StrapiErrors, a ConflictHttpException). */
const REFUSED = {
  data: null,
  error: {
    status: 409,
    name: "HttpError",
    message: "This entry cannot be deleted while other entries link to it.",
    details: {},
  },
};

// The fixture, with an account's own restrict and cascade (a loan keeps its borrower's account,
// a badge goes with its holder's), which the Filament target reports as gaps on Laravel's users,
// and a shelf with drafts and locales that a box cascades from and a crate restricts, which the
// Filament target reports as gaps too. The box's and the crate's relations have API names of their
// own, the attributes Strapi keeps them in.
const bundle: IrBundle = {
  document: {
    ...onDeleteBundle.document,
    contentTypes: [
      ...onDeleteBundle.document.contentTypes,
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
            onDelete: "restrict",
          },
        ],
      },
      {
        name: "Shelf",
        kind: "collection",
        names: { plural: "Shelves" },
        options: { draftPublish: true, localized: true },
        fields: [{ type: "string", name: "name" }],
      },
      {
        name: "Box",
        kind: "collection",
        names: { plural: "Boxes" },
        fields: [
          { type: "string", name: "label" },
          {
            type: "relation",
            name: "shelf",
            names: { api: "shelf_box" },
            relationKind: "manyToOne",
            target: "Shelf",
            onDelete: "cascade",
          },
        ],
      },
      {
        name: "Crate",
        kind: "collection",
        names: { plural: "Crates" },
        fields: [
          { type: "string", name: "label" },
          {
            type: "relation",
            name: "shelf",
            names: { api: "shelf_ref" },
            relationKind: "manyToOne",
            target: "Shelf",
            onDelete: "restrict",
          },
        ],
      },
      {
        name: "Badge",
        kind: "collection",
        fields: [
          { type: "string", name: "label" },
          {
            type: "relation",
            name: "holder",
            relationKind: "manyToOne",
            target: "User",
            onDelete: "cascade",
          },
        ],
      },
    ],
  },
  roles: onDeleteBundle.roles.map((role) =>
    role.name === "authenticated"
      ? {
          ...role,
          grants: [
            ...role.grants,
            { contentType: "Loan", actions: ["create", "read", "update", "delete"] },
            { contentType: "Badge", actions: ["create", "read", "update", "delete"] },
            { contentType: "Shelf", actions: ["create", "read", "update", "delete", "publish"] },
            { contentType: "Box", actions: ["create", "read", "update", "delete"] },
            { contentType: "Crate", actions: ["create", "read", "update", "delete"] },
          ],
        }
      : role,
  ),
};

interface Response {
  status: number;
  body: unknown;
}

const call = async (
  method: string,
  path: string,
  token?: string,
  data?: unknown,
): Promise<Response> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
};

const failures: string[] = [];
const check = (what: string, ok: boolean, detail: unknown): void => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(`${what}: ${JSON.stringify(detail)}`);
};

const refusedAlike = (r: Response): boolean =>
  r.status === 409 && JSON.stringify(r.body) === JSON.stringify(REFUSED);

interface Database {
  prepare(sql: string): {
    run(...args: unknown[]): { changes: number };
    all(...args: unknown[]): Record<string, unknown>[];
  };
  close(): void;
}

const database = (dir: string): Database => {
  const require = createRequire(join(dir, "package.json"));
  const Sqlite = require("better-sqlite3") as new (file: string) => Database;
  return new Sqlite(join(dir, ".tmp", "data.db"));
};

const sql = (dir: string, statement: string, ...args: unknown[]): Record<string, unknown>[] => {
  const db = database(dir);
  try {
    const prepared = db.prepare(statement);
    if (/^\s*select/i.test(statement)) return prepared.all(...args);
    prepared.run(...args);
    return [];
  } finally {
    db.close();
  }
};

/** How many entries of a table's documents remain, by documentId. */
const remaining = (dir: string, table: string, documentIds: string[]): number =>
  documentIds.length === 0
    ? 0
    : Number(
        sql(
          dir,
          `SELECT COUNT(*) AS n FROM ${table} WHERE document_id IN (${documentIds.map(() => "?").join(",")})`,
          ...documentIds,
        )[0]!.n,
      );

/** A registered account, moved to `role` in the database (users-permissions has no API for it). */
const account = async (dir: string, name: string, role: string) => {
  const registered = await call("POST", "/api/auth/local/register", undefined, {
    username: name,
    email: `${name}@example.test`,
    password: PASSWORD,
  });
  const body = registered.body as { jwt?: string; user?: { id: number; documentId: string } };
  if (registered.status !== 200 || body.jwt === undefined)
    throw new Error(`register ${name}: ${JSON.stringify(registered)}`);
  sql(
    dir,
    "UPDATE up_users_role_lnk SET role_id = (SELECT id FROM up_roles WHERE type = ?) WHERE user_id = ?",
    role,
    body.user!.id,
  );
  return { jwt: body.jwt, id: body.user!.id, documentId: body.user!.documentId };
};

const created = async (path: string, token: string, data: Record<string, unknown>) => {
  const r = await call("POST", `/api/${path}`, token, { data });
  const documentId = (r.body as { data?: { documentId?: string } } | null)?.data?.documentId;
  if (r.status !== 201 || documentId === undefined)
    throw new Error(`create ${path}: ${JSON.stringify(r)}`);
  return documentId;
};

const contentApi = async (dir: string): Promise<void> => {
  const maker = await account(dir, "maker", "authenticated");
  const keeper = await account(dir, "keeper", "owner");

  const property = await created("properties", maker.jwt, { name: "House" });
  const event = await created("events", maker.jwt, { title: "Open day", property });
  const visit = await created("visits", maker.jwt, { note: "Viewing", property });
  const contract = await created("contracts", maker.jwt, { reference: "C-1", property });

  const ownEvent = await call("DELETE", `/api/events/${event}`, keeper.jwt);
  check("the owner role may not delete an event itself (403)", ownEvent.status === 403, ownEvent);
  const guest = await call("DELETE", `/api/properties/${property}`);
  check("a guest may not delete a property (403)", guest.status === 403, guest);

  const refused = await call("DELETE", `/api/properties/${property}`, keeper.jwt);
  check(
    "a property a contract links to is refused with the Filament target's 409 answer",
    refusedAlike(refused),
    refused,
  );
  check(
    "the refused delete deletes nothing",
    remaining(dir, "properties", [property]) === 1 && remaining(dir, "events", [event]) === 1,
    sql(dir, "SELECT document_id FROM events"),
  );

  const unlinked = await call("DELETE", `/api/contracts/${contract}`, maker.jwt);
  check("the contract is deleted (204, Strapi 5's answer)", unlinked.status === 204, unlinked);
  const deleted = await call("DELETE", `/api/properties/${property}`, keeper.jwt);
  check("the owner role then deletes the property", deleted.status === 204, deleted);
  check(
    "its event went with it, though the owner role may not delete events",
    remaining(dir, "properties", [property]) === 0 && remaining(dir, "events", [event]) === 0,
    sql(dir, "SELECT document_id FROM events"),
  );
  check(
    "its visit stays, unlinked (setNull)",
    remaining(dir, "visits", [visit]) === 1 &&
      sql(dir, "SELECT * FROM visits_property_lnk").length === 0,
    sql(dir, "SELECT * FROM visits_property_lnk"),
  );

  // A cycle of parents, and a child of it: deleting one deletes them all, and nothing apart.
  const first = await created("tasks", maker.jwt, { title: "first" });
  const second = await created("tasks", maker.jwt, { title: "second", parent: first });
  const linked = await call("PUT", `/api/tasks/${first}`, maker.jwt, {
    data: { parent: second },
  });
  check("the first task's parent is the second", linked.status === 200, linked);
  const child = await created("tasks", maker.jwt, { title: "child", parent: first });
  const apart = await created("tasks", maker.jwt, { title: "apart" });
  const cycle = await call("DELETE", `/api/tasks/${second}`, maker.jwt);
  check(
    "deleting a task in a cycle of parents deletes the cycle and its child once",
    cycle.status === 204 &&
      remaining(dir, "tasks", [first, second, child]) === 0 &&
      remaining(dir, "tasks", [apart]) === 1,
    [cycle, sql(dir, "SELECT document_id, title FROM tasks")],
  );

  // The relations into a property apply in the order they are declared, as on the Filament
  // target: a contract naming one of its events goes with the event, before its restrict is read.
  const estate = await created("properties", maker.jwt, { name: "Estate" });
  const fair = await created("events", maker.jwt, { title: "Fair", property: estate });
  const deal = await created("contracts", maker.jwt, {
    reference: "C-3",
    property: estate,
    event: fair,
  });
  const together = await call("DELETE", `/api/properties/${estate}`, keeper.jwt);
  check(
    "a property whose event a contract names goes, the event and the contract with it",
    together.status === 204 &&
      remaining(dir, "properties", [estate]) === 0 &&
      remaining(dir, "events", [fair]) === 0 &&
      remaining(dir, "contracts", [deal]) === 0,
    [together, sql(dir, "SELECT document_id FROM contracts")],
  );
};

const contentManager = async (dir: string): Promise<void> => {
  const admin = await call("POST", "/admin/register-admin", undefined, {
    firstname: "Ada",
    lastname: "Admin",
    email: "admin@example.test",
    password: PASSWORD,
  });
  const token = (admin.body as { data?: { token?: string } } | null)?.data?.token;
  check("the first administrator registers", admin.status === 200 && token !== undefined, admin);
  if (token === undefined) return;
  await versionsAndLocales(dir, token);
  await localeDeletion(dir, token);
  const maker = await account(dir, "editor", "authenticated");
  const cm = (model: string, rest = "") => `/content-manager/collection-types/${model}${rest}`;

  const property = await created("properties", maker.jwt, { name: "Barn" });
  const event = await created("events", maker.jwt, { title: "Fair", property });
  const contract = await created("contracts", maker.jwt, { reference: "C-2", property });
  const refused = await call("DELETE", cm("api::property.property", `/${property}`), token);
  check(
    "the Content Manager's delete of a property a contract links to is refused alike",
    refusedAlike(refused) && remaining(dir, "properties", [property]) === 1,
    refused,
  );
  await call("DELETE", cm("api::contract.contract", `/${contract}`), token);
  const deleted = await call("DELETE", cm("api::property.property", `/${property}`), token);
  check(
    "the Content Manager's delete of the property then takes its event",
    deleted.status === 200 && remaining(dir, "events", [event]) === 0,
    deleted,
  );

  // A task and its milestone each cascade from the other; a bulk delete names the task and a
  // child of it, in one transaction.
  const task = await created("tasks", maker.jwt, { title: "launch" });
  const milestone = await created("milestones", maker.jwt, { name: "v1", task });
  await call("PUT", `/api/tasks/${task}`, maker.jwt, { data: { milestone } });
  const child = await created("tasks", maker.jwt, { title: "prepare", parent: task });
  const kept = await created("milestones", maker.jwt, { name: "v2" });
  const bulk = await call("POST", cm("api::task.task", "/actions/bulkDelete"), token, {
    documentIds: [task, child],
  });
  check(
    "the Content Manager's bulk delete takes the tasks and the milestone, and keeps the other",
    bulk.status === 200 &&
      remaining(dir, "tasks", [task, child]) === 0 &&
      remaining(dir, "milestones", [milestone]) === 0 &&
      remaining(dir, "milestones", [kept]) === 1,
    [bulk, sql(dir, "SELECT document_id, name FROM milestones")],
  );

  const borrower = await account(dir, "borrower", "authenticated");
  const loan = await created("loans", borrower.jwt, { item: "ladder", borrower: borrower.id });
  const user = cm("plugin::users-permissions.user", `/${borrower.documentId}`);
  const userRefused = await call("DELETE", user, token);
  check(
    "the Content Manager's delete of an account a loan names is refused alike",
    refusedAlike(userRefused) &&
      sql(dir, "SELECT id FROM up_users WHERE id = ?", borrower.id).length === 1,
    userRefused,
  );
  await call("DELETE", `/api/loans/${loan}`, borrower.jwt);
  const userDeleted = await call("DELETE", user, token);
  check(
    "once returned, the account is deleted",
    userDeleted.status === 200 &&
      sql(dir, "SELECT id FROM up_users WHERE id = ?", borrower.id).length === 0,
    userDeleted,
  );
};

const accountDeletion = async (dir: string): Promise<void> => {
  const leaver = await account(dir, "leaver", "authenticated");
  const badge = await created("badges", leaver.jwt, { label: "early", holder: leaver.id });
  const loan = await created("loans", leaver.jwt, { item: "drill", borrower: leaver.id });
  const refused = await call("DELETE", "/api/users/me", leaver.jwt, { password: PASSWORD });
  check(
    "an account a loan names is not deleted by its owner, refused alike",
    refusedAlike(refused) &&
      sql(dir, "SELECT id FROM up_users WHERE id = ?", leaver.id).length === 1 &&
      remaining(dir, "badges", [badge]) === 1,
    refused,
  );
  const signedIn = await call("GET", "/api/users/me", leaver.jwt);
  check("its session still signs in", signedIn.status === 200, signedIn);
  await call("DELETE", `/api/loans/${loan}`, leaver.jwt);
  const gone = await call("DELETE", "/api/users/me", leaver.jwt, { password: PASSWORD });
  check(
    "once returned, the account is deleted with its badge",
    gone.status === 200 &&
      sql(dir, "SELECT id FROM up_users WHERE id = ?", leaver.id).length === 0 &&
      remaining(dir, "badges", [badge]) === 0,
    gone,
  );
};

/**
 * users-permissions' own DELETE /api/users/:id, which removes an account through its user service
 * as account deletion does. No IR role is granted it, so the test grants it in the database (the
 * plugin reads a role's permissions on each request).
 */
const usersDestroy = async (dir: string): Promise<void> => {
  const steward = await account(dir, "steward", "authenticated");
  const lender = await account(dir, "lender", "authenticated");
  const loan = await created("loans", lender.jwt, { item: "saw", borrower: lender.id });
  sql(
    dir,
    "INSERT INTO up_permissions (document_id, action, created_at, updated_at, published_at) VALUES ('camis-destroy', 'plugin::users-permissions.user.destroy', 0, 0, 0)",
  );
  sql(
    dir,
    "INSERT INTO up_permissions_role_lnk (permission_id, role_id) SELECT p.id, r.id FROM up_permissions p, up_roles r WHERE p.document_id = 'camis-destroy' AND r.type = 'authenticated'",
  );
  const refused = await call("DELETE", `/api/users/${lender.id}`, steward.jwt);
  check(
    "users-permissions' DELETE /api/users/:id of an account a loan names is refused alike",
    refusedAlike(refused) &&
      sql(dir, "SELECT id FROM up_users WHERE id = ?", lender.id).length === 1,
    refused,
  );
  await call("DELETE", `/api/loans/${loan}`, lender.jwt);
  const deleted = await call("DELETE", `/api/users/${lender.id}`, steward.jwt);
  check(
    "once returned, users-permissions deletes the account",
    deleted.status === 200 &&
      sql(dir, "SELECT id FROM up_users WHERE id = ?", lender.id).length === 0,
    deleted,
  );
};

/**
 * A type with drafts and locales: unpublishing removes a version, not the entry, and is not
 * refused; a locale's delete while another remains refuses as restrict says but cascades nothing
 * (Strapi unlinks what linked to it); the last locale's delete applies both.
 */
const versionsAndLocales = async (dir: string, token: string): Promise<void> => {
  const maker = await account(dir, "shelver", "authenticated");
  const french = await call("POST", "/i18n/locales", token, {
    name: "French (fr)",
    code: "fr",
    isDefault: false,
  });
  check("the administrator adds French", french.status === 200, french);
  const shelf = await created("shelves", maker.jwt, { name: "Oak" });
  const translated = await call("PUT", `/api/shelves/${shelf}?locale=fr`, maker.jwt, {
    data: { name: "Chêne" },
  });
  check("the shelf has a French entry", translated.status === 200, translated);
  const crate = await created("crates", maker.jwt, { label: "apples", shelf_ref: shelf });
  const box = await created("boxes", maker.jwt, {
    label: "pears",
    shelf_box: { documentId: shelf, locale: "fr" },
  });
  const crateLinks = () => sql(dir, "SELECT * FROM crates_shelf_ref_lnk").length;
  const unpublished = await call(
    "POST",
    `/content-manager/collection-types/api::shelf.shelf/${shelf}/actions/unpublish?locale=en`,
    token,
    {},
  );
  check(
    "unpublishing the shelf a crate links to is not refused, and the crate keeps its draft's link",
    unpublished.status === 200 && remaining(dir, "crates", [crate]) === 1 && crateLinks() === 1,
    [unpublished.status, sql(dir, "SELECT * FROM crates_shelf_ref_lnk")],
  );
  const french2 = await call("DELETE", `/api/shelves/${shelf}?locale=fr`, maker.jwt);
  check(
    "deleting the French entry while the English one remains deletes no box, which Strapi unlinks",
    french2.status === 204 &&
      remaining(dir, "boxes", [box]) === 1 &&
      sql(dir, "SELECT * FROM boxes_shelf_box_lnk").length === 0 &&
      remaining(dir, "shelfs", [shelf]) === 1,
    [french2, sql(dir, "SELECT id, locale FROM shelfs")],
  );
  const refused = await call("DELETE", `/api/shelves/${shelf}`, maker.jwt);
  check(
    "deleting the English entry, the last, is refused alike while the crate links to it",
    refusedAlike(refused) && remaining(dir, "shelfs", [shelf]) === 1,
    refused,
  );
  await call("DELETE", `/api/crates/${crate}`, maker.jwt);
  const box2 = await created("boxes", maker.jwt, { label: "plums", shelf_box: shelf });
  const last = await call("DELETE", `/api/shelves/${shelf}`, maker.jwt);
  check(
    "the last locale's delete takes the box linked to it",
    last.status === 204 &&
      remaining(dir, "shelfs", [shelf]) === 0 &&
      remaining(dir, "boxes", [box2]) === 0 &&
      remaining(dir, "boxes", [box]) === 1,
    [last, sql(dir, "SELECT document_id, label FROM boxes")],
  );
};

/**
 * An administrator's delete of a locale (Settings > Internationalization) deletes every entry in
 * it through the query engine: i18n's extension applies the rules first, in one transaction.
 */
const localeDeletion = async (dir: string, token: string): Promise<void> => {
  const maker = await account(dir, "translator", "authenticated");
  const added = await call("POST", "/i18n/locales", token, {
    name: "German (de)",
    code: "de",
    isDefault: false,
  });
  const german = (added.body as { id?: number } | null)?.id;
  check("the administrator adds German", added.status === 200 && german !== undefined, added);
  // A shelf in English and German whose German entry a crate restricts, and one only in German
  // that a box cascades from.
  const both = await created("shelves", maker.jwt, { name: "Birch" });
  await call("PUT", `/api/shelves/${both}?locale=de`, maker.jwt, { data: { name: "Birke" } });
  const only = await created("shelves?locale=de", maker.jwt, { name: "Ulme" });
  const crate = await created("crates", maker.jwt, {
    label: "figs",
    shelf_ref: { documentId: both, locale: "de" },
  });
  const box = await created("boxes", maker.jwt, {
    label: "dates",
    shelf_box: { documentId: only, locale: "de" },
  });
  // The documents with a German entry (each a draft and a published version).
  const shelves = () =>
    sql(dir, "SELECT DISTINCT document_id FROM shelfs WHERE locale = 'de' ORDER BY document_id");

  const refused = await call("DELETE", `/i18n/locales/${german}`, token);
  check(
    "deleting the German locale is refused alike while a crate links to an entry in it",
    refusedAlike(refused) &&
      shelves().length === 2 &&
      remaining(dir, "boxes", [box]) === 1 &&
      sql(dir, "SELECT * FROM crates_shelf_ref_lnk").length > 0,
    [
      refused,
      shelves(),
      remaining(dir, "boxes", [box]),
      sql(dir, "SELECT * FROM crates_shelf_ref_lnk"),
    ],
  );
  await call("DELETE", `/api/crates/${crate}`, maker.jwt);
  const deleted = await call("DELETE", `/i18n/locales/${german}`, token);
  check(
    "then it goes, with the shelf it was the last locale of and the box that cascades from it",
    deleted.status === 200 &&
      shelves().length === 0 &&
      remaining(dir, "shelfs", [only]) === 0 &&
      sql(dir, "SELECT DISTINCT locale FROM shelfs WHERE document_id = ?", both).length === 1 &&
      remaining(dir, "boxes", [box]) === 0,
    [deleted, sql(dir, "SELECT document_id, locale FROM shelfs"), remaining(dir, "boxes", [box])],
  );
};

/** A delete whose filters narrow Strapi's lookup to part of the entry cascades nothing. */
const narrowedDelete = async (dir: string): Promise<void> => {
  const maker = await account(dir, "narrower", "authenticated");
  const property = await created("properties", maker.jwt, { name: "Mill" });
  const event = await created("events", maker.jwt, { title: "Harvest", property });
  const narrowed = await call(
    "DELETE",
    `/api/properties/${property}?filters[name][$eq]=Barn`,
    maker.jwt,
  );
  check(
    "a delete whose filters leave the property is refused (400 ValidationError), its event kept",
    narrowed.status === 400 &&
      (narrowed.body as { error?: { name?: string } } | null)?.error?.name === "ValidationError" &&
      remaining(dir, "properties", [property]) === 1 &&
      remaining(dir, "events", [event]) === 1,
    narrowed,
  );
};

const pollUntilUp = async (timeoutMs: number): Promise<boolean> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      // No role reads properties without a session: a booted project answers 403.
      const res = await fetch(`${BASE}/api/properties`);
      if (res.status === 403) return true;
      if (res.status === 404 || res.status >= 500) return false;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
};

const result = strapiAdapter.generate(bundle, { projectName: "properties" });
const errors = result.gaps.gaps.filter((g) => g.severity === "error");
check("the fixture generates with no error gap", errors.length === 0, errors);
const dir = await mkdtemp(join(tmpdir(), "camis-on-delete-"));
try {
  await materialize(result, dir);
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
    env: { ...process.env, NODE_ENV: "production", PORT, STRAPI_TELEMETRY_DISABLED: "true" },
  });
  try {
    if (!(await pollUntilUp(180_000))) failures.push("Strapi did not answer GET /api/properties");
    else {
      await contentApi(dir);
      await narrowedDelete(dir);
      await contentManager(dir);
      await accountDeletion(dir);
      await usersDestroy(dir);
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
  console.error(`ON-DELETE SMOKE FAIL:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("ON-DELETE SMOKE PASS");
