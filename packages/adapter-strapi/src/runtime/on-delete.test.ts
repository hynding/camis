import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database, type Model } from "@strapi/database";
import { errors } from "@strapi/utils";
import {
  BATCH_SIZE,
  CHANGED_MESSAGE,
  CONFLICT_MESSAGE,
  NO_DOCUMENT_MESSAGE,
  PARTIAL_DELETE_MESSAGE,
  guardDeletes,
  guardedLocaleService,
  guardedUserService,
  type OnDeleteRules,
} from "./on-delete";

// The runtime runs on Strapi's own query engine, so its link tables, nested relation filters,
// transactions and row locks are Strapi's: over a throwaway SQLite database, and over PostgreSQL and
// MySQL where CAMIS_TEST_POSTGRES_URL and CAMIS_TEST_MYSQL_URL name a server (CI's
// on-delete-databases job; unit tests reach no server without them). Strapi's document service is
// not installed here: a small one stands in, built as Strapi 5.48's is, its methods wrapped by the
// middlewares `use` adds (ctx: uid, contentType, action, params), and its delete removing every
// entry of the document in the locales asked for (each version), each in a transaction. CI's
// strapi-enforcement-boot job runs scripts/on-delete-smoke.ts against a booted Strapi.

const USER = "plugin::users-permissions.user";
const PROPERTY = "api::property.property";
const EVENT = "api::event.event";
const TICKET = "api::ticket.ticket";
const CONTRACT = "api::contract.contract";
const VISIT = "api::visit.visit";
const TASK = "api::task.task";
const MILESTONE = "api::milestone.milestone";
const NOTE = "api::note.note";
const SHELF = "api::shelf.shelf";
const BOX = "api::box.box";
const CRATE = "api::crate.crate";

const RULES: OnDeleteRules = {
  [PROPERTY]: [
    { uid: EVENT, field: "property", onDelete: "cascade" },
    { uid: CONTRACT, field: "property", onDelete: "restrict" },
  ],
  [EVENT]: [
    { uid: TICKET, field: "event", onDelete: "restrict" },
    { uid: CONTRACT, field: "event", onDelete: "cascade" },
  ],
  [TASK]: [
    { uid: TASK, field: "parent", onDelete: "cascade" },
    { uid: MILESTONE, field: "task", onDelete: "cascade" },
  ],
  [MILESTONE]: [{ uid: TASK, field: "milestone", onDelete: "cascade" }],
  [TICKET]: [{ uid: NOTE, field: "ticket", onDelete: "restrict" }],
  [USER]: [
    { uid: NOTE, field: "owner", onDelete: "cascade" },
    { uid: CONTRACT, field: "signer", onDelete: "restrict" },
  ],
  [SHELF]: [
    { uid: BOX, field: "shelf", onDelete: "cascade" },
    { uid: CRATE, field: "shelf", onDelete: "restrict" },
  ],
};

const relation = (target: string) => ({ type: "relation", relation: "manyToOne", target });
const LOCALIZED = new Set([SHELF]);
const VERSIONED = new Set([PROPERTY, EVENT, TICKET]);
const model = (uid: string, table: string, attributes: Record<string, unknown>) => ({
  uid,
  singularName: table,
  tableName: table,
  attributes: {
    id: { type: "increments" },
    documentId: { type: "string" },
    ...(LOCALIZED.has(uid) ? { locale: { type: "string" } } : {}),
    publishedAt: { type: "datetime" },
    name: { type: "string" },
    ...attributes,
  },
});
const models = [
  model(USER, "up_users", {}),
  model(PROPERTY, "properties", {}),
  model(EVENT, "events", { property: relation(PROPERTY) }),
  model(TICKET, "tickets", { event: relation(EVENT) }),
  model(CONTRACT, "contracts", {
    property: relation(PROPERTY),
    event: relation(EVENT),
    signer: relation(USER),
  }),
  model(VISIT, "visits", { property: relation(PROPERTY) }),
  model(TASK, "tasks", { parent: relation(TASK), milestone: relation(MILESTONE) }),
  model(MILESTONE, "milestones", { task: relation(TASK) }),
  model(NOTE, "notes", { owner: relation(USER), ticket: relation(TICKET) }),
  model(SHELF, "shelves", {}),
  model(BOX, "boxes", { shelf: relation(SHELF) }),
  model(CRATE, "crates", { shelf: relation(SHELF) }),
] as unknown as Model[];

type Middleware = (
  ctx: { uid: string; contentType: unknown; action: string; params: Record<string, unknown> },
  next: () => Promise<unknown>,
) => Promise<unknown>;

let db: Database;
const middlewares: Middleware[] = [];
let seq = 0;

const getModel = (uid: string) => ({
  uid,
  options: { draftAndPublish: VERSIONED.has(uid) },
  pluginOptions: LOCALIZED.has(uid) ? { i18n: { localized: true } } : {},
});

/** The entries of a document a delete in `locale` removes, as Strapi's deleteDocument looks them up. */
const lookup = (uid: string, documentId: string, locale: unknown): Record<string, unknown> => {
  if (!LOCALIZED.has(uid) || locale === "*") return { documentId };
  return { documentId, locale: locale === undefined || locale === "" ? "en" : locale };
};

const repository = (uid: string) => ({
  async delete(params: Record<string, unknown>) {
    const documentId = params.documentId as string;
    if (VERSIONED.has(uid) && params.status === "draft")
      throw new Error("Cannot delete a draft document");
    const entries = await db
      .query(uid)
      // Its filters narrow the lookup, as transformParamsToQuery makes them its where.
      .findMany({
        where: {
          ...((params.filters as object | undefined) ?? {}),
          ...lookup(uid, documentId, params.locale),
        },
        select: ["id"],
      });
    for (const entry of entries) await db.query(uid).delete({ where: { id: entry.id } });
    return { documentId, entries };
  },
  // Each removes one version of the document, not the document.
  async unpublish(params: Record<string, unknown>) {
    await db.query(uid).deleteMany({
      where: { documentId: params.documentId, publishedAt: { $notNull: true } },
    });
  },
  async discardDraft(params: Record<string, unknown>) {
    await db.query(uid).deleteMany({
      where: { documentId: params.documentId, publishedAt: { $null: true } },
    });
  },
});

const documents = Object.assign(
  (uid: string) => {
    const source = repository(uid);
    return Object.fromEntries(
      Object.entries(source).map(([action, method]) => [
        action,
        (params: Record<string, unknown> = {}) => {
          const ctx = { uid, contentType: getModel(uid), action, params };
          let index = 0;
          const next = async (): Promise<unknown> =>
            index < middlewares.length
              ? middlewares[index++]!(ctx, next)
              : db.transaction(() => method(ctx.params));
          return next();
        },
      ]),
    ) as ReturnType<typeof repository>;
  },
  {
    use(middleware: Middleware) {
      middlewares.push(middleware);
    },
  },
);

const strapi = {
  db: {
    query: (uid: string) => db.query(uid),
    // Strapi's own query engine calls it with no callback too, through the global strapi.
    transaction: <T>(
      work: (scope: { trx: { raw(sql: string): PromiseLike<unknown> } }) => Promise<T>,
    ): Promise<T> =>
      db.transaction(work as unknown as Parameters<Database["transaction"]>[0]) as Promise<T>,
    inTransaction: () => db.inTransaction(),
    queryBuilder: (uid: string) => db.queryBuilder(uid),
    get metadata() {
      return db.metadata;
    },
    get dialect() {
      return db.dialect;
    },
    get lifecycles() {
      return db.lifecycles;
    },
  },
  documents,
  getModel,
  plugin: (name: string) => ({
    service: (service: string) => {
      if (name !== "i18n" || service !== "locales") throw new Error(`no ${name}.${service}`);
      return { getDefaultLocale: async () => "en" };
    },
  }),
};

/** A document's entries: a draft, and a published copy for a type with drafts. */
const create = async (
  uid: string,
  data: Record<string, unknown> = {},
  documentId = `${uid.split(".")[1]}-${++seq}`,
): Promise<string> => {
  await db.query(uid).create({ data: { ...data, documentId, publishedAt: null } });
  if (VERSIONED.has(uid))
    await db.query(uid).create({ data: { ...data, documentId, publishedAt: new Date() } });
  return documentId;
};

/** The id of the draft entry of a document, which a relation names. */
const entry = async (uid: string, documentId: string, locale?: string): Promise<number> =>
  (
    (await db.query(uid).findOne({
      where: { documentId, publishedAt: { $null: true }, ...(locale ? { locale } : {}) },
    })) as { id: number }
  ).id;

/**
 * Links an entry to another through the relation's link table: the query engine's update of a
 * relation reads a booted Strapi's models, which a cycle needs after both entries exist.
 */
const link = async (
  uid: string,
  field: string,
  from: number,
  to: number,
  connection: Database["connection"] = db.connection,
): Promise<void> => {
  const { name, joinColumn, inverseJoinColumn } = linkTable(uid, field);
  await connection(name).insert({ [joinColumn.name]: from, [inverseJoinColumn.name]: to });
};

const linkTable = (uid: string, field: string) =>
  (
    db.metadata.get(uid).attributes[field] as unknown as {
      joinTable: {
        name: string;
        joinColumn: { name: string };
        inverseJoinColumn: { name: string };
      };
    }
  ).joinTable;

/** How a promise turned out, without throwing. */
const settle = (work: PromiseLike<unknown>): Promise<"done" | "failed"> =>
  Promise.resolve(work).then(
    () => "done",
    () => "failed",
  );

/** Whether work is still waiting after a while: on a lock, here. */
const after = <T>(work: Promise<T>, ms = 500): Promise<T | "waiting"> =>
  Promise.race([work, new Promise<"waiting">((done) => setTimeout(() => done("waiting"), ms))]);

/**
 * Holds the next delete of the type once the on-delete middleware has let it through, before
 * Strapi removes its entries: where another request's write could slip in between the two.
 */
let held: { uid: string; reached: () => void; release: Promise<void> } | undefined;
const holdDelete = (uid: string) => {
  let reached!: () => void;
  let release!: () => void;
  const hold = {
    reached: new Promise<void>((done) => (reached = done)),
    release: () => release(),
  };
  held = { uid, reached, release: new Promise<void>((done) => (release = done)) };
  return hold;
};

/** The first deletes of a type that wait for each other here, before the on-delete middleware. */
const meeting = {
  uid: "",
  waiting: 0,
  all: 0,
  met: () => undefined as void,
  together: Promise.resolve(),
};
const meetBeforeDeleting = (uid: string, all: number): void => {
  let met!: () => void;
  const together = new Promise<void>((done) => (met = done));
  Object.assign(meeting, { uid, waiting: 0, all, met, together });
  // Not forever: a delete that never comes must not hang the test.
  setTimeout(met, 3000);
};

/** An error as the database driver gives it for a lock it cannot take. */
const lockError = (code: string): Error =>
  Object.assign(new Error(`lock conflict (${code})`), { code });

const count = (uid: string, where: Record<string, unknown> = {}): Promise<number> =>
  db.query(uid).count({ where });

const refused = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("the delete was not refused");
};

type Server = {
  name: string;
  client: "sqlite" | "postgres" | "mysql";
  url: string | undefined;
  /** The isolation level every transaction runs at, where not the server's default. */
  isolation?: "READ COMMITTED" | "REPEATABLE READ";
};

// PostgreSQL defaults to read committed, MySQL to repeatable read: each runs at both.
const SERVERS: Server[] = [
  { name: "SQLite", client: "sqlite", url: "" },
  { name: "PostgreSQL", client: "postgres", url: process.env.CAMIS_TEST_POSTGRES_URL },
  {
    name: "PostgreSQL, repeatable read",
    client: "postgres",
    url: process.env.CAMIS_TEST_POSTGRES_URL,
    isolation: "REPEATABLE READ",
  },
  { name: "MySQL", client: "mysql", url: process.env.CAMIS_TEST_MYSQL_URL },
  {
    name: "MySQL, read committed",
    client: "mysql",
    url: process.env.CAMIS_TEST_MYSQL_URL,
    isolation: "READ COMMITTED",
  },
];

/** Each new connection set to the server's isolation level, as a deployment may configure it. */
const isolated = ({ client, isolation }: Server) =>
  isolation === undefined
    ? {}
    : {
        afterCreate: (
          connection: { query(sql: string, done: (error: Error | null) => void): void },
          done: (error: Error | null, connection: unknown) => void,
        ): void => {
          // Not returned: the pool would await mysql2's query, which refuses to be awaited.
          connection.query(
            client === "postgres"
              ? `SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL ${isolation}`
              : `SET SESSION TRANSACTION ISOLATION LEVEL ${isolation}`,
            (error) => done(error, connection),
          );
        },
      };

const quiet = () => undefined;

/** A server's URL as the connection Strapi's dialects take: they set options on it. */
const serverConnection = (url: string) => {
  const { hostname, port, username, password, pathname } = new URL(url);
  return {
    host: hostname,
    port: Number(port),
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    database: pathname.slice(1),
  };
};

/** A database over the server, its tables made (or brought up to date) from the models. */
const open = async (server: Server, directory: string): Promise<Database> => {
  const { client, url } = server;
  const database = new Database({
    connection:
      client === "sqlite"
        ? {
            client,
            connection: { filename: join(directory, "on-delete.db") },
            useNullAsDefault: true,
          }
        : {
            client,
            connection: serverConnection(url!),
            pool: { min: 0, max: 10, ...isolated(server) },
          },
    settings: { runMigrations: false, migrations: { dir: directory } },
    logger: { info: quiet, warn: quiet, debug: quiet, error: quiet },
  } as ConstructorParameters<typeof Database>[0]);
  await database.init({ models });
  await database.schema.sync();
  return database;
};

describe.each(SERVERS.filter((server) => server.url !== undefined))("on $name", (server) => {
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "camis-on-delete-"));
    (globalThis as { strapi?: unknown }).strapi = strapi;
    db = await open(server, directory);
    middlewares.length = 0;
    middlewares.push(async (ctx, next) => {
      if (ctx.uid === meeting.uid && ctx.action === "delete" && db.inTransaction()) {
        meeting.waiting += 1;
        if (meeting.waiting === meeting.all) meeting.met();
        if (meeting.waiting <= meeting.all) await meeting.together;
      }
      return next();
    });
    guardDeletes(strapi, RULES);
    middlewares.push(async (ctx, next) => {
      const hold = held;
      if (hold !== undefined && ctx.uid === hold.uid && ctx.action === "delete") {
        held = undefined;
        hold.reached();
        await hold.release;
      }
      return next();
    });
  });

  afterAll(async () => {
    await db.destroy();
    delete (globalThis as { strapi?: unknown }).strapi;
    rmSync(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const m of models) await db.query(m.uid).deleteMany({});
  });

  describe("restrict", () => {
    it("refuses a delete while an entry links to it, with Strapi's HttpError for 409, and deletes nothing", async () => {
      const property = await create(PROPERTY, { name: "House" });
      const target = await entry(PROPERTY, property);
      await create(EVENT, { name: "Open day", property: target });
      await create(CONTRACT, { name: "C-1", property: target });

      const error = await refused(strapi.documents(PROPERTY).delete({ documentId: property }));

      expect(error).toBeInstanceOf(errors.HttpError);
      expect(error).toMatchObject({
        status: 409,
        name: "HttpError",
        message: CONFLICT_MESSAGE,
        details: {},
        expose: true,
      });
      expect(CONFLICT_MESSAGE).toBe("This entry cannot be deleted while other entries link to it.");
      expect(await count(PROPERTY)).toBe(2);
      expect(await count(EVENT)).toBe(2);
      // The event's draft and published entries, each linking to the property.
      expect(await count(EVENT, { property: { documentId: property } })).toBe(2);
    });

    it("counts a link from any version of the entry that links", async () => {
      const property = await create(PROPERTY);
      const published = (await db.query(PROPERTY).findOne({
        where: { documentId: property, publishedAt: { $notNull: true } },
      })) as { id: number };
      await create(CONTRACT, { property: published.id });
      expect(
        await refused(strapi.documents(PROPERTY).delete({ documentId: property })),
      ).toMatchObject({ status: 409 });
    });

    it("refuses a delete a cascade reaches, and rolls the cascade back", async () => {
      const property = await create(PROPERTY);
      const event = await create(EVENT, { property: await entry(PROPERTY, property) });
      await create(TICKET, { event: await entry(EVENT, event) });

      expect(
        await refused(strapi.documents(PROPERTY).delete({ documentId: property })),
      ).toMatchObject({ status: 409 });
      expect(await count(PROPERTY)).toBe(2);
      expect(await count(EVENT)).toBe(2);
    });

    it("rolls back the dependents a cascade deleted before a later one was refused", async () => {
      const property = await create(PROPERTY);
      const target = await entry(PROPERTY, property);
      // The first event is deleted first (read by id); the second's ticket refuses it.
      await create(EVENT, { property: target });
      const refusing = await create(EVENT, { property: target });
      await create(TICKET, { event: await entry(EVENT, refusing) });

      expect(
        await refused(strapi.documents(PROPERTY).delete({ documentId: property })),
      ).toMatchObject({ status: 409 });
      expect(await count(EVENT)).toBe(4);
      expect(await count(PROPERTY)).toBe(2);
    });

    it("lets the entry go once nothing links to it", async () => {
      const property = await create(PROPERTY);
      const contract = await create(CONTRACT, { property: await entry(PROPERTY, property) });
      await refused(strapi.documents(PROPERTY).delete({ documentId: property }));
      await strapi.documents(CONTRACT).delete({ documentId: contract });
      await strapi.documents(PROPERTY).delete({ documentId: property });
      expect(await count(PROPERTY)).toBe(0);
    });
  });

  describe("cascade", () => {
    it("deletes every version of each entry that links to it, and leaves a setNull one unlinked", async () => {
      const property = await create(PROPERTY);
      const other = await create(PROPERTY);
      const target = await entry(PROPERTY, property);
      await create(EVENT, { property: target });
      await create(EVENT, { property: target });
      const kept = await create(EVENT, { property: await entry(PROPERTY, other) });
      const visit = await create(VISIT, { property: target });

      await strapi.documents(PROPERTY).delete({ documentId: property });

      expect(await count(PROPERTY, { documentId: property })).toBe(0);
      expect(await count(EVENT)).toBe(2);
      expect(await count(EVENT, { documentId: kept })).toBe(2);
      expect(await count(VISIT, { documentId: visit })).toBe(1);
      expect(await count(VISIT, { property: { id: { $notNull: true } } })).toBe(0);
    });

    it("deletes each dependent through the document service, so its own rules apply", async () => {
      const grandparent = await create(TASK);
      const parent = await create(TASK, { parent: await entry(TASK, grandparent) });
      await create(TASK, { parent: await entry(TASK, parent) });
      await create(MILESTONE, { task: await entry(TASK, parent) });
      const apart = await create(TASK);
      const deleted: string[] = [];
      middlewares.unshift(async (ctx, next) => {
        if (ctx.action === "delete") deleted.push(ctx.uid);
        return next();
      });
      try {
        await strapi.documents(TASK).delete({ documentId: grandparent });
      } finally {
        middlewares.shift();
      }
      expect(deleted.sort()).toEqual([MILESTONE, TASK, TASK, TASK]);
      expect(await count(MILESTONE)).toBe(0);
      expect((await db.query(TASK).findMany({})).map((t) => t.documentId)).toEqual([apart]);
    });

    it("walks a cycle of parents once, deleting each entry of it and what hangs from it", async () => {
      const first = await create(TASK);
      const second = await create(TASK, { parent: await entry(TASK, first) });
      await link(TASK, "parent", await entry(TASK, first), await entry(TASK, second));
      await create(TASK, { parent: await entry(TASK, first) });
      const apart = await create(TASK);

      await strapi.documents(TASK).delete({ documentId: first });

      expect((await db.query(TASK).findMany({})).map((t) => t.documentId)).toEqual([apart]);
    });

    it("deletes a task and its milestone, each cascading from the other, from either", async () => {
      for (const deleted of [TASK, MILESTONE]) {
        const task = await create(TASK);
        const milestone = await create(MILESTONE, { task: await entry(TASK, task) });
        await link(TASK, "milestone", await entry(TASK, task), await entry(MILESTONE, milestone));
        const kept = await create(MILESTONE);

        await strapi.documents(deleted).delete({ documentId: deleted === TASK ? task : milestone });

        expect(await count(TASK)).toBe(0);
        expect((await db.query(MILESTONE).findMany({})).map((m) => m.documentId)).toEqual([kept]);
        await strapi.documents(MILESTONE).delete({ documentId: kept });
      }
    });

    it(`reads the entries that link to it ${BATCH_SIZE} at a time`, async () => {
      const property = await create(PROPERTY);
      const target = await entry(PROPERTY, property);
      const many = BATCH_SIZE * 2 + 5;
      for (let i = 0; i < many; i++) await create(EVENT, { property: target });
      const queries: { sql: string; bindings?: unknown[] }[] = [];
      const listen = (query: { sql: string; bindings?: unknown[] }) => queries.push(query);
      db.connection.on("query", listen);
      try {
        await strapi.documents(PROPERTY).delete({ documentId: property });
      } finally {
        db.connection.off("query", listen);
      }
      expect(await count(EVENT)).toBe(0);
      // Each read of the event's link to the property, a batch at a time.
      const batches = queries.filter(
        (q) =>
          /^select/i.test(q.sql) &&
          q.sql.includes(linkTable(EVENT, "property").name) &&
          /\blimit\b/i.test(q.sql),
      );
      expect(batches.length).toBeGreaterThanOrEqual(3);
      expect(batches.every((q) => q.bindings?.includes(BATCH_SIZE))).toBe(true);
    });

    it("starts each delete afresh: one refused and rolled back leaves the next one whole", async () => {
      const parent = await create(TASK);
      await create(TASK, { parent: await entry(TASK, parent) });
      const property = await create(PROPERTY);
      const contract = await create(CONTRACT, { property: await entry(PROPERTY, property) });
      await create(EVENT, { property: await entry(PROPERTY, property) });
      await refused(strapi.documents(PROPERTY).delete({ documentId: property }));
      await strapi.documents(CONTRACT).delete({ documentId: contract });

      await strapi.documents(PROPERTY).delete({ documentId: property });
      await strapi.documents(TASK).delete({ documentId: parent });

      expect(await count(EVENT)).toBe(0);
      expect(await count(TASK)).toBe(0);
    });

    it("deletes alike when a bulk delete of one transaction names an entry and one that cascades from it", async () => {
      const parent = await create(TASK);
      const child = await create(TASK, { parent: await entry(TASK, parent) });
      await create(TASK, { parent: await entry(TASK, child) });
      // The Content Manager's bulk delete: every document's delete at once, in one transaction.
      await db.transaction(() =>
        Promise.all(
          [parent, child].map((documentId) => strapi.documents(TASK).delete({ documentId })),
        ),
      );
      expect(await count(TASK)).toBe(0);
    });
  });

  describe("a delete its filters narrow to some of the entry's entries", () => {
    it("is refused (400) rather than cascade while part of the entry stays, and deletes nothing", async () => {
      const property = await create(PROPERTY);
      await create(EVENT, { property: await entry(PROPERTY, property) });
      const error = await refused(
        strapi.documents(PROPERTY).delete({
          documentId: property,
          filters: { publishedAt: { $notNull: true } },
        }),
      );
      expect(error).toBeInstanceOf(errors.ValidationError);
      expect(error).toMatchObject({ name: "ValidationError", message: PARTIAL_DELETE_MESSAGE });
      expect(await count(PROPERTY)).toBe(2);
      expect(await count(EVENT)).toBe(2);
    });

    it("goes ahead where nothing cascades from the type, restrict having found nothing", async () => {
      const ticket = await create(TICKET);
      await strapi
        .documents(TICKET)
        .delete({ documentId: ticket, filters: { publishedAt: { $notNull: true } } });
      expect(await count(TICKET, { documentId: ticket })).toBe(1);
    });

    it("goes ahead where the filters keep every entry", async () => {
      const property = await create(PROPERTY, { name: "House" });
      await create(EVENT, { property: await entry(PROPERTY, property) });
      await strapi
        .documents(PROPERTY)
        .delete({ documentId: property, filters: { name: { $eq: "House" } } });
      expect(await count(PROPERTY)).toBe(0);
      expect(await count(EVENT)).toBe(0);
    });
  });

  describe("what is no delete of the entry", () => {
    it("applies nothing on unpublishing or discarding a draft, which remove one version", async () => {
      const property = await create(PROPERTY);
      await create(CONTRACT, { property: await entry(PROPERTY, property) });
      await create(EVENT, { property: await entry(PROPERTY, property) });
      await strapi.documents(PROPERTY).unpublish({ documentId: property });
      await strapi.documents(PROPERTY).discardDraft({ documentId: property });
      expect(await count(EVENT)).toBe(2);
      expect(await count(CONTRACT)).toBe(1);
    });

    it("leaves Strapi to refuse a draft-only delete of a type with drafts", async () => {
      const property = await create(PROPERTY);
      await create(EVENT, { property: await entry(PROPERTY, property) });
      await expect(
        strapi.documents(PROPERTY).delete({ documentId: property, status: "draft" }),
      ).rejects.toThrow("Cannot delete a draft document");
      expect(await count(EVENT)).toBe(2);
    });

    it("applies cascade only when a type's last locale goes, and restrict to each locale deleted", async () => {
      const shelf = `shelf-${++seq}`;
      await db.query(SHELF).create({ data: { documentId: shelf, locale: "en" } });
      await db.query(SHELF).create({ data: { documentId: shelf, locale: "fr" } });
      const en = await entry(SHELF, shelf, "en");
      const fr = await entry(SHELF, shelf, "fr");
      await create(BOX, { shelf: fr });
      const crate = await create(CRATE, { shelf: en });

      // French goes while English remains: no box is deleted, Strapi unlinks the one linked to it.
      await strapi.documents(SHELF).delete({ documentId: shelf, locale: "fr" });
      expect(await count(BOX)).toBe(1);
      expect(await count(SHELF)).toBe(1);

      // English (the default locale) is refused while a crate links to it.
      expect(await refused(strapi.documents(SHELF).delete({ documentId: shelf }))).toMatchObject({
        status: 409,
      });
      await strapi.documents(CRATE).delete({ documentId: crate });

      // The last locale takes the boxes linked to it.
      await create(BOX, { shelf: en });
      await strapi.documents(SHELF).delete({ documentId: shelf, locale: "en" });
      expect(await count(SHELF)).toBe(0);
      expect(await count(BOX, { shelf: { id: { $notNull: true } } })).toBe(0);
      expect(await count(BOX)).toBe(1);
    });

    it("applies both to a delete of every locale at once", async () => {
      const shelf = `shelf-${++seq}`;
      await db.query(SHELF).create({ data: { documentId: shelf, locale: "en" } });
      await db.query(SHELF).create({ data: { documentId: shelf, locale: "fr" } });
      await create(BOX, { shelf: await entry(SHELF, shelf, "fr") });
      await strapi.documents(SHELF).delete({ documentId: shelf, locale: "*" });
      expect(await count(SHELF)).toBe(0);
      expect(await count(BOX)).toBe(0);
    });

    it("refuses a delete of a locale a crate links to, even with another locale left", async () => {
      const shelf = `shelf-${++seq}`;
      await db.query(SHELF).create({ data: { documentId: shelf, locale: "en" } });
      await db.query(SHELF).create({ data: { documentId: shelf, locale: "fr" } });
      await create(CRATE, { shelf: await entry(SHELF, shelf, "fr") });
      expect(
        await refused(strapi.documents(SHELF).delete({ documentId: shelf, locale: "fr" })),
      ).toMatchObject({ status: 409 });
      await strapi.documents(SHELF).delete({ documentId: shelf, locale: "en" });
      expect(await count(SHELF)).toBe(1);
    });
  });

  describe("the order of a type's rules", () => {
    it("applies them in the order the relations are declared, as the Filament target does", async () => {
      // The contract restricts the property's delete and cascades from the event's: deleting the
      // property deletes its event first, and the contract with it, so nothing restricts it then.
      const property = await create(PROPERTY);
      const target = await entry(PROPERTY, property);
      const event = await create(EVENT, { property: target });
      await create(CONTRACT, { property: target, event: await entry(EVENT, event) });

      await strapi.documents(PROPERTY).delete({ documentId: property });

      expect(await count(PROPERTY)).toBe(0);
      expect(await count(EVENT)).toBe(0);
      expect(await count(CONTRACT)).toBe(0);
    });

    it("refuses it still where the contract hangs from no event the delete takes", async () => {
      const property = await create(PROPERTY);
      const target = await entry(PROPERTY, property);
      await create(EVENT, { property: target });
      await create(CONTRACT, { property: target, event: await entry(EVENT, await create(EVENT)) });
      expect(
        await refused(strapi.documents(PROPERTY).delete({ documentId: property })),
      ).toMatchObject({ status: 409 });
      expect(await count(EVENT)).toBe(4);
    });
  });

  describe("a delete naming no entry", () => {
    it("is refused (400) for a type whose delete restricts or cascades, deleting nothing", async () => {
      const property = await create(PROPERTY, { name: "House" });
      await create(EVENT, { property: await entry(PROPERTY, property) });
      for (const params of [{}, { filters: { name: { $eq: "House" } } }, { documentId: 7 }]) {
        const error = await refused(strapi.documents(PROPERTY).delete(params));
        expect(error).toBeInstanceOf(errors.ValidationError);
        expect(error).toMatchObject({ message: NO_DOCUMENT_MESSAGE });
      }
      expect(await count(PROPERTY)).toBe(2);
      expect(await count(EVENT)).toBe(2);
    });
  });

  describe("a lock another delete holds", () => {
    it("retries the delete from the start when the database gives up a deadlock before it removes anything", async () => {
      for (const code of ["40P01", "ER_LOCK_DEADLOCK"]) {
        const property = await create(PROPERTY);
        await create(EVENT, { property: await entry(PROPERTY, property) });
        let thrown = 0;
        // The cascade's delete of the event meets the lock first, once.
        middlewares.unshift(async (ctx, next) => {
          if (ctx.uid === EVENT && thrown === 0) {
            thrown += 1;
            throw lockError(code);
          }
          return next();
        });
        try {
          await strapi.documents(PROPERTY).delete({ documentId: property });
        } finally {
          middlewares.shift();
        }
        expect(thrown).toBe(1);
        expect(await count(PROPERTY)).toBe(0);
        expect(await count(EVENT)).toBe(0);
      }
    });

    it("answers 409 rather than retry once Strapi has begun removing the entry", async () => {
      const property = await create(PROPERTY);
      await create(EVENT, { property: await entry(PROPERTY, property) });
      middlewares.push(async (ctx, next) => {
        if (ctx.uid === PROPERTY) throw lockError("40P01");
        return next();
      });
      try {
        const error = await refused(strapi.documents(PROPERTY).delete({ documentId: property }));
        expect(error).toBeInstanceOf(errors.HttpError);
        expect(error).toMatchObject({ status: 409, name: "HttpError", message: CHANGED_MESSAGE });
      } finally {
        middlewares.pop();
      }
      expect(CHANGED_MESSAGE).toBe(
        "This entry changed while it was being deleted: send the delete again.",
      );
      expect(await count(PROPERTY)).toBe(2);
      expect(await count(EVENT)).toBe(2);
    });
  });

  // Another request, on a connection of its own, linking an entry to the one being deleted.
  describe.runIf(server.client !== "sqlite")("another request's link, at the same time", () => {
    it.each([
      ["restricts", CONTRACT],
      ["cascades", EVENT],
    ])(
      "makes a link to the entry, through a relation that %s, wait for the delete and then fail",
      async (_, linking) => {
        const property = await create(PROPERTY);
        const target = await entry(PROPERTY, property);
        const dependent = await entry(linking, await create(linking));
        const hold = holdDelete(PROPERTY);
        const deleting = settle(strapi.documents(PROPERTY).delete({ documentId: property }));
        await hold.reached;

        const linked = settle(link(linking, "property", dependent, target));
        expect(await after(linked)).toBe("waiting");
        hold.release();

        expect(await deleting).toBe("done");
        expect(await linked).toBe("failed");
        expect(await count(PROPERTY)).toBe(0);
        expect(await count(linking, { property: { id: { $notNull: true } } })).toBe(0);
      },
      20_000,
    );

    it("refuses the delete when a link begun before it commits while it waits", async () => {
      const property = await create(PROPERTY);
      const target = await entry(PROPERTY, property);
      const contract = await entry(CONTRACT, await create(CONTRACT));
      const other = await db.connection.transaction();
      await link(CONTRACT, "property", contract, target, other);

      const deleting = strapi.documents(PROPERTY).delete({ documentId: property });
      const outcome = refused(deleting);
      expect(await after(settle(deleting))).toBe("waiting");
      await other.commit();

      expect(await outcome).toMatchObject({ status: 409, message: CONFLICT_MESSAGE });
      expect(await count(PROPERTY)).toBe(2);
      expect(await count(CONTRACT, { property: { id: { $notNull: true } } })).toBe(1);
    }, 20_000);

    it("deletes the entry a link begun before it commits while it waits, where it cascades", async () => {
      const property = await create(PROPERTY);
      const target = await entry(PROPERTY, property);
      const event = await create(EVENT);
      const other = await db.connection.transaction();
      await link(EVENT, "property", await entry(EVENT, event), target, other);

      const deleting = settle(strapi.documents(PROPERTY).delete({ documentId: property }));
      expect(await after(deleting)).toBe("waiting");
      await other.commit();

      expect(await deleting).toBe("done");
      expect(await count(PROPERTY)).toBe(0);
      expect(await count(EVENT, { documentId: event })).toBe(0);
    }, 20_000);

    it("refuses rather than leave part of the document another request adds meanwhile", async () => {
      const shelf = `shelf-${++seq}`;
      await db.query(SHELF).create({ data: { documentId: shelf, locale: "en" } });
      await create(BOX, { shelf: await entry(SHELF, shelf, "en") });
      const hold = holdDelete(SHELF);
      const deleting = strapi.documents(SHELF).delete({ documentId: shelf, locale: "*" });
      const outcome = settle(deleting);
      await hold.reached;

      // Its German entry, and a crate on it, which restricts its delete.
      const adding = (async () => {
        const german = (await db
          .query(SHELF)
          .create({ data: { documentId: shelf, locale: "de" } })) as { id: number };
        await create(CRATE, { shelf: german.id });
      })();
      const added = await after(adding);
      hold.release();

      if (added === "waiting") {
        // MySQL's locks keep the entry out until the delete is over: it is added after.
        expect(await outcome).toBe("done");
        await adding;
        expect((await db.query(SHELF).findMany({})).map((e) => e.locale)).toEqual(["de"]);
        expect(await count(BOX)).toBe(0);
      } else {
        expect(await refused(deleting)).toMatchObject({ status: 409, message: CHANGED_MESSAGE });
        const locales = (await db.query(SHELF).findMany({})).map((e) => e.locale);
        expect(locales.sort()).toEqual(["de", "en"]);
        expect(await count(BOX, { shelf: { locale: "en" } })).toBe(1);
      }
      expect(await count(CRATE, { shelf: { locale: "de" } })).toBe(1);
    }, 20_000);

    it.each([
      ["refuses it", true],
      ["deletes it whole", false],
    ])(
      "%s when a publish commits while the delete waits, a contract linking its new version or not",
      async (_, linked) => {
        // The publish replaces the published entry with a new one, in a transaction of its own.
        const property = await create(PROPERTY);
        const published = (await db.query(PROPERTY).findOne({
          where: { documentId: property, publishedAt: { $notNull: true } },
        })) as { id: number };
        const contract = await entry(CONTRACT, await create(CONTRACT));
        const publish = await db.connection.transaction();
        await publish("properties").where({ id: published.id }).del();
        await publish("properties").insert({ document_id: property, published_at: new Date() });
        const [fresh] = (await publish("properties")
          .where({ document_id: property })
          .whereNotNull("published_at")
          .select("id")) as { id: number }[];
        if (linked) await link(CONTRACT, "property", contract, fresh!.id, publish);

        const deleting = strapi.documents(PROPERTY).delete({ documentId: property });
        const outcome = settle(deleting);
        expect(await after(outcome)).toBe("waiting");
        await publish.commit();

        if (linked) {
          expect(await refused(deleting)).toMatchObject({ status: 409, message: CONFLICT_MESSAGE });
          expect(await count(PROPERTY, { documentId: property })).toBe(2);
        } else {
          expect(await outcome).toBe("done");
          expect(await count(PROPERTY, { documentId: property })).toBe(0);
        }
      },
      20_000,
    );

    it("finishes two deletes that cascade into each other, neither hanging nor failing", async () => {
      const first = await create(TASK);
      const second = await create(TASK, { parent: await entry(TASK, first) });
      await link(TASK, "parent", await entry(TASK, first), await entry(TASK, second));
      // Each delete reaches the other's entry while the other holds it.
      meetBeforeDeleting(TASK, 2);
      try {
        const outcomes = await Promise.all(
          [first, second].map((documentId) =>
            settle(strapi.documents(TASK).delete({ documentId })),
          ),
        );
        expect(outcomes).toEqual(["done", "done"]);
      } finally {
        meeting.uid = "";
      }
      expect(await count(TASK)).toBe(0);
    }, 20_000);
  });

  it.runIf(server.isolation !== undefined)(
    "runs every transaction at the isolation level asked",
    async () => {
      const level = await db.transaction(async ({ trx }) =>
        server.client === "postgres"
          ? (
              (await trx.raw("SHOW transaction_isolation")) as {
                rows: { transaction_isolation: string }[];
              }
            ).rows[0]!.transaction_isolation
          : // MySQL 8 names it transaction_isolation, MariaDB before 11.1 tx_isolation.
            (
              (await trx.raw(
                "SHOW SESSION VARIABLES WHERE Variable_name IN ('transaction_isolation', 'tx_isolation')",
              )) as [{ Value: string }[]]
            )[0][0]!.Value,
      );
      expect(level.toUpperCase().replace(/[-_]/g, " ")).toBe(server.isolation);
    },
  );

  describe("i18n's delete of a locale", () => {
    // i18n's locales service, as Strapi 5.48's: its delete removes every entry of the locale of
    // each localized type through the query engine, then the locale.
    const LOCALES: Record<number, string> = { 1: "en", 2: "fr" };
    const removed: string[] = [];
    // Where a test holds i18n's delete after the rules were applied and before it deletes.
    let beforeDeleting: () => Promise<void> = async () => undefined;
    const service = {
      findById: async (id: number) =>
        LOCALES[id] === undefined ? null : { id, code: LOCALES[id] },
      async delete({ id }: { id: number }) {
        const code = LOCALES[id];
        if (code === undefined) return null;
        await beforeDeleting();
        removed.push(code);
        for (const uid of LOCALIZED) await db.query(uid).deleteMany({ where: { locale: code } });
        return { id, code };
      },
      getDefaultLocale: async () => "en",
    };
    type Counted = typeof service & { count(): Promise<number> };
    const guarded = () => guardedLocaleService(strapi, service, RULES);
    const shelfIn = async (...locales: string[]): Promise<string> => {
      const shelf = `shelf-${++seq}`;
      for (const locale of locales)
        await db.query(SHELF).create({ data: { documentId: shelf, locale } });
      return shelf;
    };

    beforeEach(() => {
      removed.length = 0;
      beforeDeleting = async () => undefined;
    });

    it("answers alike guarded twice", async () => {
      const twice = guardedLocaleService(strapi, guarded(), RULES);
      await shelfIn("en", "fr");
      const held = await entry(SHELF, await shelfIn("fr"));
      const crate = await create(CRATE, { shelf: held });
      expect(await refused(twice.delete({ id: 2 }))).toMatchObject({ status: 409 });
      await strapi.documents(CRATE).delete({ documentId: crate });
      await twice.delete({ id: 2 });
      expect(removed).toEqual(["fr"]);
      expect(await count(SHELF)).toBe(1);
    });

    it.runIf(server.client !== "sqlite")(
      "refuses (409) rather than delete an entry another request adds to the locale meanwhile",
      async () => {
        await shelfIn("fr");
        let reached!: () => void;
        let release!: () => void;
        const atDelete = new Promise<void>((done) => (reached = done));
        const released = new Promise<void>((done) => (release = done));
        beforeDeleting = async () => {
          reached();
          await released;
        };
        const deleting = guarded().delete({ id: 2 });
        const outcome = settle(deleting);
        await atDelete;

        // Another request's French shelf, and a crate on it, which restricts its delete.
        const adding = (async () => {
          const added = (await db
            .query(SHELF)
            .create({ data: { documentId: `shelf-${++seq}`, locale: "fr" } })) as { id: number };
          await create(CRATE, { shelf: added.id });
          return added.id;
        })();
        const added = await after(adding);
        release();

        if (added === "waiting") {
          // MySQL's gap locks keep the entry out until the delete is over: it is added after.
          expect(await outcome).toBe("done");
          await adding;
          expect(await count(SHELF)).toBe(1);
        } else {
          expect(await refused(deleting)).toMatchObject({ status: 409, message: CHANGED_MESSAGE });
          expect(await count(SHELF)).toBe(2);
        }
        expect(await count(CRATE, { shelf: { locale: "fr" } })).toBe(1);
      },
      20_000,
    );

    it("is refused (409) while a crate links to an entry in the locale, deleting nothing", async () => {
      const both = await shelfIn("en", "fr");
      const french = await shelfIn("fr");
      await create(CRATE, { shelf: await entry(SHELF, both, "fr") });
      await create(BOX, { shelf: await entry(SHELF, french, "fr") });

      expect(await refused(guarded().delete({ id: 2 }))).toMatchObject({
        status: 409,
        message: CONFLICT_MESSAGE,
      });
      expect(removed).toEqual([]);
      expect(await count(SHELF)).toBe(3);
      expect(await count(BOX)).toBe(1);
    });

    it("deletes what cascades from an entry whose last locale it is, and no more", async () => {
      const both = await shelfIn("en", "fr");
      const french = await shelfIn("fr");
      const kept = await create(BOX, { shelf: await entry(SHELF, both, "fr") });
      await create(BOX, { shelf: await entry(SHELF, french, "fr") });
      await create(CRATE, { shelf: await entry(SHELF, both, "en") });

      await guarded().delete({ id: 2 });

      expect(removed).toEqual(["fr"]);
      expect((await db.query(SHELF).findMany({})).map((e) => [e.documentId, e.locale])).toEqual([
        [both, "en"],
      ]);
      // The box on the French entry of a shelf still in English is Strapi's to unlink.
      expect((await db.query(BOX).findMany({})).map((b) => b.documentId)).toEqual([kept]);
    });

    it("reads the locale again for an entry that joins a type it already read, applying the rules to it", async () => {
      const french = await shelfIn("fr");
      await create(BOX, { shelf: await entry(SHELF, french, "fr") });
      let joined: string | undefined;
      // Once its first read of the shelves is done, a French shelf with a box joins them, in the
      // delete's own transaction, as a cascade's own work could.
      const joining = {
        ...strapi,
        db: {
          ...strapi.db,
          lifecycles: strapi.db.lifecycles,
          queryBuilder: (uid: string) => {
            const builder = strapi.db.queryBuilder(uid);
            if (uid !== SHELF || joined !== undefined) return builder;
            const execute = builder.execute.bind(builder);
            return Object.assign(builder, {
              execute: async (...options: Parameters<typeof execute>) => {
                const read = await execute(...options);
                joined = `shelf-${++seq}`;
                const shelf = (await db
                  .query(SHELF)
                  .create({ data: { documentId: joined, locale: "fr" } })) as { id: number };
                await create(BOX, { shelf: shelf.id });
                return read;
              },
            });
          },
        },
      };

      await guardedLocaleService(joining, service, RULES).delete({ id: 2 });

      expect(joined).toBeDefined();
      expect(removed).toEqual(["fr"]);
      expect(await count(SHELF)).toBe(0);
      // Its box cascaded with it: the rules were applied to it, not only to the first shelf.
      expect(await count(BOX)).toBe(0);
    });

    it("rolls back what it cascaded when a later entry of the locale refuses", async () => {
      const french = await shelfIn("fr");
      await create(BOX, { shelf: await entry(SHELF, french, "fr") });
      const both = await shelfIn("en", "fr");
      await create(CRATE, { shelf: await entry(SHELF, both, "fr") });

      expect(await refused(guarded().delete({ id: 2 }))).toMatchObject({ status: 409 });
      expect(await count(SHELF)).toBe(3);
      expect(await count(BOX)).toBe(1);
    });

    it.each([
      ["guarded once", (own: Counted) => own],
      // As by a protected copy of the i18n extension that kept the generated one's lines (#156).
      ["guarded twice", (own: Counted) => guardedLocaleService(strapi, own, RULES)],
    ])(
      "lets the count i18n's delete leaves running, for its metrics, end after the delete's transaction (%s)",
      async (_, inner) => {
        await shelfIn("fr");
        let counting: Promise<number> | undefined;
        const wrapped: Counted = guardedLocaleService(
          strapi,
          inner({
            ...service,
            // As i18n's: its delete sends a metrics event it does not wait for, which counts locales.
            async delete(params: { id: number }) {
              const deleted = await service.delete(params);
              counting = wrapped.count();
              return deleted;
            },
            count: () => db.query(SHELF).count({}),
          }),
          RULES,
        );
        await wrapped.delete({ id: 2 });
        expect(await counting).toBe(0);
      },
    );

    it("keeps the service's other methods, and a locale it does not know to the service", async () => {
      expect(await guarded().getDefaultLocale()).toBe("en");
      expect(await guarded().delete({ id: 9 })).toBeNull();
      expect(removed).toEqual([]);
    });
  });

  describe("users-permissions' removal of an account", () => {
    const removed: unknown[] = [];
    const service = {
      async remove(params: Record<string, unknown>) {
        removed.push(params);
        return db.query(USER).delete({ where: params });
      },
      fetch: () => "kept",
    };
    const guarded = () => guardedUserService(strapi, service, RULES);

    beforeEach(() => {
      removed.length = 0;
    });

    it("is refused while a contract names the account its signer, removing nothing", async () => {
      await create(USER, { name: "signer" }, "user-1");
      const user = await entry(USER, "user-1");
      const note = await create(NOTE, { owner: user });
      await create(CONTRACT, { signer: user });

      expect(await refused(guarded().remove({ id: user }))).toMatchObject({ status: 409 });
      expect(removed).toEqual([]);
      expect(await count(USER)).toBe(1);
      expect(await count(NOTE, { documentId: note })).toBe(1);
    });

    it("deletes the notes the account owns, then the account, keeping the service's other methods", async () => {
      await create(USER, {}, "user-2");
      const user = await entry(USER, "user-2");
      await create(NOTE, { owner: user });
      const others = await create(NOTE);

      await guarded().remove({ id: user });

      expect(removed).toEqual([{ id: user }]);
      expect(await count(USER)).toBe(0);
      expect((await db.query(NOTE).findMany({})).map((n) => n.documentId)).toEqual([others]);
      expect(guarded().fetch()).toBe("kept");
    });

    // A project's protected copy of the extension may guard what the safeguards module guards.
    it("answers alike guarded twice", async () => {
      const twice = guardedUserService(strapi, guarded(), RULES);
      await create(USER, {}, "user-3");
      const user = await entry(USER, "user-3");
      await create(NOTE, { owner: user });
      const contract = await create(CONTRACT, { signer: user });
      expect(await refused(twice.remove({ id: user }))).toMatchObject({ status: 409 });
      await strapi.documents(CONTRACT).delete({ documentId: contract });
      await twice.remove({ id: user });
      expect(removed).toEqual([{ id: user }]);
      expect([await count(USER), await count(NOTE)]).toEqual([0, 0]);
    });
  });
});
