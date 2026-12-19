import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database, type Model } from "@strapi/database";
import { errors } from "@strapi/utils";
import {
  BATCH_SIZE,
  CONFLICT_MESSAGE,
  PARTIAL_DELETE_MESSAGE,
  guardDeletes,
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
  [EVENT]: [{ uid: TICKET, field: "event", onDelete: "restrict" }],
  [TASK]: [
    { uid: TASK, field: "parent", onDelete: "cascade" },
    { uid: MILESTONE, field: "task", onDelete: "cascade" },
  ],
  [MILESTONE]: [{ uid: TASK, field: "milestone", onDelete: "cascade" }],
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
const VERSIONED = new Set([PROPERTY, EVENT]);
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
  model(CONTRACT, "contracts", { property: relation(PROPERTY), signer: relation(USER) }),
  model(VISIT, "visits", { property: relation(PROPERTY) }),
  model(TASK, "tasks", { parent: relation(TASK), milestone: relation(MILESTONE) }),
  model(MILESTONE, "milestones", { task: relation(TASK) }),
  model(NOTE, "notes", { owner: relation(USER) }),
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

/** The runtime's reads of each type, as its query engine was asked them. */
const reads: { uid: string; params: Record<string, unknown> }[] = [];

const strapi = {
  db: {
    query(uid: string) {
      const query = db.query(uid);
      return {
        ...query,
        findMany(params: Record<string, unknown>) {
          reads.push({ uid, params });
          return query.findMany(params);
        },
      };
    },
    // Strapi's own query engine calls it with no callback too, through the global strapi.
    transaction: <T>(work: (scope: { trx: unknown }) => Promise<T>): Promise<T> =>
      db.transaction(work as unknown as Parameters<Database["transaction"]>[0]) as Promise<T>,
    inTransaction: () => db.inTransaction(),
    queryBuilder: (uid: string) => db.queryBuilder(uid),
    get metadata() {
      return db.metadata;
    },
    get dialect() {
      return db.dialect;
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
const link = async (uid: string, field: string, from: number, to: number): Promise<void> => {
  const { joinTable } = db.metadata.get(uid).attributes[field] as unknown as {
    joinTable: { name: string; joinColumn: { name: string }; inverseJoinColumn: { name: string } };
  };
  await db
    .connection(joinTable.name)
    .insert({ [joinTable.joinColumn.name]: from, [joinTable.inverseJoinColumn.name]: to });
};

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

type Server = { name: string; client: "sqlite" | "postgres" | "mysql"; url: string | undefined };

const SERVERS: Server[] = [
  { name: "SQLite", client: "sqlite", url: "" },
  { name: "PostgreSQL", client: "postgres", url: process.env.CAMIS_TEST_POSTGRES_URL },
  { name: "MySQL", client: "mysql", url: process.env.CAMIS_TEST_MYSQL_URL },
];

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
const open = async ({ client, url }: Server, directory: string): Promise<Database> => {
  const database = new Database({
    connection:
      client === "sqlite"
        ? {
            client,
            connection: { filename: join(directory, "on-delete.db") },
            useNullAsDefault: true,
          }
        : { client, connection: serverConnection(url!), pool: { min: 0, max: 10 } },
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
    guardDeletes(strapi, RULES);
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
      reads.length = 0;
      await strapi.documents(PROPERTY).delete({ documentId: property });
      expect(await count(EVENT)).toBe(0);
      const batches = reads.filter((r) => r.uid === EVENT);
      expect(batches.length).toBeGreaterThanOrEqual(3);
      expect(batches.every((r) => r.params.limit === BATCH_SIZE)).toBe(true);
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
      const event = await create(EVENT);
      await strapi
        .documents(EVENT)
        .delete({ documentId: event, filters: { publishedAt: { $notNull: true } } });
      expect(await count(EVENT, { documentId: event })).toBe(1);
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
  });
});
