// A relation's onDelete on Strapi (issue #155), copied into each generated project whose IR states
// restrict or cascade as src/on-delete/guard.ts. Strapi keeps relations in link tables whose rows go
// with either entry, so on its own a delete only unlinks what links to the entry. The
// users-permissions extension registers guardDeletes as a document service middleware, which
// every delete through Strapi passes (the content API's core service, the Content Manager's single
// and bulk deletes, account deletion's documents and code calling strapi.documents()), and wraps
// the user service's remove, which deletes an account through the query engine.
//
// What a delete applies, as the Filament target's GuardsDependents does, each relation in the
// order it is declared: `restrict` refuses it with 409 while any entry (any version or locale)
// links to it, and `cascade` deletes each document that links to it, through the document
// service, so each one's own rules apply, whatever the caller may do to it: the option makes them
// part of this entry. It all runs in the delete's transaction, so a refusal anywhere leaves
// everything as it was. A delete of one locale while another remains is not the entry's: restrict
// still refuses it while an entry links to a locale it deletes (Strapi would unlink it), but
// nothing cascades. Unpublishing and discarding a draft remove one version, not the entry, and are
// left alone. A delete whose filters leave part of the entry it cascaded from is refused (400).
//
// Another request may link an entry to this one while the delete runs. On PostgreSQL and MySQL the
// delete first locks the entries it removes (SELECT ... FOR UPDATE), and reads the links with
// locking reads, which see what other transactions committed: a link's foreign key check waits
// for the delete and then fails, and a link written before the lock is committed (or rolled back)
// before the delete reads it. Strapi then removes only the entries locked, so an entry of the
// document added meanwhile (another locale) is left as if added after. SQLite runs one write at a
// time. Two deletes cascading into each other can deadlock; the database gives one up, and that one
// starts again, or answers 409 once Strapi has begun removing its entries.

import { AsyncLocalStorage } from "node:async_hooks";
import { errors } from "@strapi/utils";

/** A relation into a type that restricts or cascades its delete. */
export interface Dependent {
  /** The type holding the relation. */
  uid: string;
  /** The relation's attribute. */
  field: string;
  /** "restrict" or "cascade"; a string, as src/on-delete/rules.json is read. */
  onDelete: string;
}

/** The type deleted's uid → the relations into it that restrict or cascade its delete. */
export type OnDeleteRules = Record<string, readonly Dependent[]>;

/** The Filament target's message for the same refusal, so both targets answer alike. */
export const CONFLICT_MESSAGE = "This entry cannot be deleted while other entries link to it.";

/** The answer to a delete that would cascade yet leave part of the entry (400, ValidationError). */
export const PARTIAL_DELETE_MESSAGE =
  "This entry's delete leaves some of its versions or locales, so the entries that go with it cannot be deleted: delete it whole.";

/** The answer to a delete of a type with rules that names no entry (400, ValidationError). */
export const NO_DOCUMENT_MESSAGE =
  "A delete of this type must name the entry it deletes by its documentId.";

/** The answer to a delete another one's locks kept from finishing (409, HttpError). */
export const CHANGED_MESSAGE =
  "This entry changed while it was being deleted: send the delete again.";

/** How many linking entries a cascade reads at a time. */
export const BATCH_SIZE = 100;

/** How many times a delete may start, when the database gives it up for a deadlock. */
const ATTEMPTS = 5;

/** A short wait, longer each attempt and apart for each delete, so two do not meet again. */
const backOff = (attempt: number): Promise<void> =>
  new Promise((done) => setTimeout(done, attempt * (10 + Math.random() * 40)));

type Row = Record<string, unknown>;

interface Query {
  count(params: { where: Row }): Promise<number>;
  findMany(params: Row): Promise<Row[]>;
}

/** Strapi's query builder, which runs in the transaction under way. */
interface RowQuery {
  select(columns: string[]): RowQuery;
  where(where: Row): RowQuery;
  orderBy(orderBy: Row): RowQuery;
  limit(count: number): RowQuery;
  forUpdate(): RowQuery;
  execute(): Promise<Row[]>;
}

/** A relation's link table: a row per link, from the dependent's entry to the deleted one's. */
interface LinkTable {
  name: string;
  joinColumn: { name: string };
  inverseJoinColumn: { name: string };
}

/** A knex transaction, for the one statement of PostgreSQL's the query builder has no call for. */
interface Transaction {
  raw(sql: string): PromiseLike<unknown>;
}

/** The query engine's event after a deleteMany: the type, its where, and how many rows went. */
interface DeleteManyEvent {
  model: { uid: string };
  params: { where?: Row };
  result?: unknown;
}

interface DocumentContext {
  uid: string;
  action: string;
  params: Row;
}

type DocumentMiddleware = (ctx: DocumentContext, next: () => Promise<unknown>) => Promise<unknown>;

interface TypeModel {
  pluginOptions?: { i18n?: { localized?: boolean } };
}

export interface OnDeleteStrapi {
  db: {
    query(uid: string): Query;
    queryBuilder(uid: string): RowQuery;
    transaction<T>(work: (scope: { trx: Transaction }) => Promise<T>): Promise<T>;
    inTransaction(): boolean;
    metadata: { get(uid: string): { attributes: Record<string, unknown> } };
    lifecycles: {
      subscribe(subscriber: { afterDeleteMany(event: DeleteManyEvent): Promise<void> }): unknown;
    };
    dialect: { client: string };
  };
  documents: ((uid: string) => { delete(params: Row): Promise<unknown> }) & {
    use(middleware: DocumentMiddleware): unknown;
  };
  getModel(uid: string): TypeModel | undefined;
  plugin(name: string): { service(name: string): { getDefaultLocale?(): Promise<string> } };
}

/**
 * An HttpError for 409: Strapi's errors middleware answers it with its status and Strapi's error
 * body, as `{ data: null, error: { status: 409, name: "HttpError", message, details: {} } }`, the
 * body the Filament target's Strapi API style gives. http-errors' HttpError cannot be constructed;
 * http-errors makes its own errors the same way, an Error given its prototype.
 */
const httpConflict = (message: string): Error => {
  const error = Object.assign(new Error(message), {
    name: "HttpError",
    status: 409,
    statusCode: 409,
    expose: true,
    details: {},
  });
  Object.setPrototypeOf(error, errors.HttpError.prototype);
  return error;
};

/** The refusal of a delete while entries link to what it removes. */
export const conflict = (): Error => httpConflict(CONFLICT_MESSAGE);

/** The documents one delete has reached, by type and documentId; shared along its cascade. */
const reachedByDelete = new AsyncLocalStorage<Set<string>>();

const reachedKey = (uid: string, documentId: string): string => `${uid}:${documentId}`;

const localized = (strapi: OnDeleteStrapi, uid: string): boolean =>
  strapi.getModel(uid)?.pluginOptions?.i18n?.localized === true;

/**
 * The rows a query reads, locked against other transactions where the database can: the reads
 * then also see what others committed since this transaction began (MySQL's are otherwise of a
 * snapshot). SQLite runs one write at a time, and has no such lock.
 */
const locked = (strapi: OnDeleteStrapi, query: RowQuery): Promise<Row[]> =>
  (strapi.db.dialect.client === "sqlite" ? query : query.forUpdate()).execute();

const linkTable = (strapi: OnDeleteStrapi, dependent: Dependent): LinkTable => {
  const attribute = strapi.db.metadata.get(dependent.uid).attributes[dependent.field] as
    | { joinTable?: LinkTable }
    | undefined;
  const table = attribute?.joinTable;
  if (table === undefined)
    throw new Error(`${dependent.uid}.${dependent.field}: no link table to read its links from`);
  return table;
};

/** The locales a delete names, or undefined for every one: a type without locales, or "*". */
const deletedLocales = async (
  strapi: OnDeleteStrapi,
  uid: string,
  locale: unknown,
): Promise<string[] | undefined> => {
  if (!localized(strapi, uid) || locale === "*") return undefined;
  // Strapi's deleteDocument deletes the default locale when the delete names none.
  if (locale === undefined || locale === null || locale === "")
    return [await strapi.plugin("i18n").service("locales").getDefaultLocale!()];
  return (Array.isArray(locale) ? locale : [locale]).map(String);
};

/**
 * The entries of the document a delete removes, locked, and whether they are all of it: a delete
 * of one locale while another remains removes part of it.
 */
const lockEntries = async (
  strapi: OnDeleteStrapi,
  uid: string,
  documentId: string,
  locale: unknown,
): Promise<{ ids: unknown[]; whole: boolean; locales: string[] | undefined }> => {
  const locales = await deletedLocales(strapi, uid, locale);
  const entries = await locked(
    strapi,
    strapi.db
      .queryBuilder(uid)
      .select(locales === undefined ? ["id"] : ["id", "locale"])
      .where({ documentId }),
  );
  const removed =
    locales === undefined ? entries : entries.filter((e) => locales.includes(String(e.locale)));
  return { ids: removed.map((e) => e.id), whole: removed.length === entries.length, locales };
};

/** Refuses the delete while an entry of a restricting relation links to an entry it removes. */
const restrict = async (strapi: OnDeleteStrapi, dependent: Dependent, ids: unknown[]) => {
  if (ids.length === 0) return;
  const table = linkTable(strapi, dependent);
  const links = await locked(
    strapi,
    strapi.db
      .queryBuilder(table.name)
      .select([table.joinColumn.name])
      .where({ [table.inverseJoinColumn.name]: { $in: ids } })
      .limit(1),
  );
  if (links.length > 0) throw conflict();
};

/**
 * Deletes each document of a cascading relation that links to the entries, every version and
 * locale, through the document service. Its links are read a batch at a time by id, so a delete
 * further along, which removes links already read, does not move the next batch.
 */
const cascade = async (
  strapi: OnDeleteStrapi,
  dependent: Dependent,
  ids: unknown[],
  reached: Set<string>,
): Promise<void> => {
  if (ids.length === 0) return;
  const table = linkTable(strapi, dependent);
  const done = new Set<string>();
  for (let after = 0; ; ) {
    const links = await locked(
      strapi,
      strapi.db
        .queryBuilder(table.name)
        .select(["id", table.joinColumn.name])
        .where({ [table.inverseJoinColumn.name]: { $in: ids }, id: { $gt: after } })
        .orderBy({ id: "asc" })
        .limit(BATCH_SIZE),
    );
    if (links.length === 0) return;
    after = Number(links[links.length - 1]!.id);
    const linking = await locked(
      strapi,
      strapi.db
        .queryBuilder(dependent.uid)
        .select(["documentId"])
        .where({ id: { $in: links.map((l) => l[table.joinColumn.name]) } }),
    );
    for (const documentId of new Set(linking.map((e) => String(e.documentId)))) {
      // One this delete has reached is being deleted already, further up.
      if (done.has(documentId) || reached.has(reachedKey(dependent.uid, documentId))) continue;
      done.add(documentId);
      await strapi.documents(dependent.uid).delete({ documentId, locale: "*" });
    }
  }
};

/** The code of a delete that found entries of the document it had not locked. */
const CHANGED_CODE = "CAMIS_ENTRY_CHANGED";

/**
 * Whether the delete met another transaction: the database gave it up over a lock (PostgreSQL:
 * deadlock, serialization failure, lock not available; MySQL: deadlock, lock wait timeout), or
 * the document gained an entry after the delete locked its own.
 */
const metAnother = (error: unknown): boolean => {
  const codes = [
    "40P01",
    "40001",
    "55P03",
    "ER_LOCK_DEADLOCK",
    "ER_LOCK_WAIT_TIMEOUT",
    CHANGED_CODE,
  ];
  for (let e = error; e instanceof Error; e = (e as { cause?: unknown }).cause)
    if (codes.includes(String((e as { code?: unknown }).code))) return true;
  return false;
};

/**
 * Entries of the document in the locales a delete names that it did not lock: one another
 * transaction added (a publish's new version, a new locale) while the delete waited or ran.
 */
const unlocked = async (
  strapi: OnDeleteStrapi,
  uid: string,
  documentId: string,
  locales: string[] | undefined,
  ids: unknown[],
): Promise<number> =>
  (
    await locked(
      strapi,
      strapi.db
        .queryBuilder(uid)
        .select(["id"])
        .where({
          documentId,
          id: { $notIn: ids },
          ...(locales === undefined ? {} : { locale: { $in: locales } }),
        }),
    )
  ).length;

/**
 * Runs work in a transaction: its own one, on PostgreSQL at read committed whatever the server's
 * default, so that each read after a lock it waited for sees what was committed meanwhile (at
 * repeatable read the transaction's snapshot predates the wait); else the one under way.
 */
const inTransaction = <T>(strapi: OnDeleteStrapi, work: () => Promise<T>): Promise<T> => {
  const own = !strapi.db.inTransaction();
  return strapi.db.transaction(async ({ trx }) => {
    if (own && strapi.db.dialect.client === "postgres")
      await trx.raw("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    return work();
  });
};

/**
 * Applies the type's rules to a delete of the document (in `locale`), then lets it remove the
 * entries the rules were applied to.
 */
const applyRules = async <T>(
  strapi: OnDeleteStrapi,
  dependents: readonly Dependent[],
  uid: string,
  documentId: string,
  locale: unknown,
  remove: (ids: unknown[]) => Promise<T>,
  /** Whether `remove` deletes the entry, so what it leaves of the entry is checked. */
  removes = true,
): Promise<T> => {
  const run = async (reached: Set<string>, removing: { begun: boolean }): Promise<T> => {
    const { ids, whole, locales } = await lockEntries(strapi, uid, documentId, locale);
    if (whole) reached.add(reachedKey(uid, documentId));
    let cascaded = false;
    for (const d of dependents)
      if (d.onDelete === "restrict") await restrict(strapi, d, ids);
      else if (d.onDelete === "cascade" && whole) {
        await cascade(strapi, d, ids, reached);
        cascaded = true;
      }
    // An entry the document gained while the delete waited for its locks: start again.
    if ((await unlocked(strapi, uid, documentId, locales, ids)) > 0)
      throw Object.assign(new Error(CHANGED_MESSAGE), { code: CHANGED_CODE });
    removing.begun = true;
    const removed = await remove(ids);
    // One it gained since, past the locks: refuse rather than leave part of it.
    if (removes && (await unlocked(strapi, uid, documentId, locales, ids)) > 0)
      throw httpConflict(CHANGED_MESSAGE);
    // A delete's filters narrow which entries Strapi deletes; one that left part of the entry
    // after its dependents went is refused, and the transaction takes the cascade back.
    if (
      removes &&
      cascaded &&
      (await strapi.db.query(uid).count({ where: { id: { $in: ids } } })) > 0
    )
      throw new errors.ValidationError(PARTIAL_DELETE_MESSAGE);
    return removed;
  };
  const reached = reachedByDelete.getStore();
  // A delete a cascade reached: a lock conflict goes up to the delete that began it.
  if (reached !== undefined) return inTransaction(strapi, () => run(reached, { begun: false }));
  // Only a delete whose transaction is its own can start it again.
  const own = !strapi.db.inTransaction();
  for (let attempt = 1; ; attempt += 1) {
    const removing = { begun: false };
    try {
      const fresh = new Set<string>();
      return await reachedByDelete.run(fresh, () =>
        inTransaction(strapi, () => run(fresh, removing)),
      );
    } catch (error) {
      if (!metAnother(error)) throw error;
      // Strapi's middlewares run once a delete: one under way cannot go through them again.
      if (own && !removing.begun && attempt < ATTEMPTS) {
        await backOff(attempt);
        continue;
      }
      throw httpConflict(CHANGED_MESSAGE);
    }
  }
};

/** The delete's filters, narrowed to the entries the rules were applied to. */
const narrowed = (filters: unknown, ids: unknown[]): Row => {
  const only = { id: { $in: ids } };
  return filters === undefined || filters === null ? only : { $and: [filters, only] };
};

/** The document service middleware that applies the rules to each delete of a type they name. */
export const onDeleteMiddleware =
  (strapi: OnDeleteStrapi, rules: OnDeleteRules): DocumentMiddleware =>
  async (ctx, next) => {
    const dependents = Object.prototype.hasOwnProperty.call(rules, ctx.uid)
      ? rules[ctx.uid]
      : undefined;
    if (ctx.action !== "delete" || dependents === undefined) return next();
    const documentId = ctx.params.documentId;
    // Strapi would take a delete naming no entry for one of whatever its filters match.
    if (typeof documentId !== "string" || documentId === "")
      throw new errors.ValidationError(NO_DOCUMENT_MESSAGE);
    return applyRules(strapi, dependents, ctx.uid, documentId, ctx.params.locale, (ids) => {
      ctx.params = { ...ctx.params, filters: narrowed(ctx.params.filters, ids) };
      return next();
    });
  };

/** Registers the middleware; users-permissions' register calls it, before any delete can run. */
export const guardDeletes = (strapi: OnDeleteStrapi, rules: OnDeleteRules): void => {
  strapi.documents.use(onDeleteMiddleware(strapi, rules));
};

const USER_UID = "plugin::users-permissions.user";

/**
 * users-permissions' user service with its remove guarded: it deletes the accounts its `where`
 * names through the query engine (DELETE /api/users/:id, and account deletion's DELETE
 * /api/users/me), past the document service, so the rules into the user apply here.
 */
export const guardedUserService = <S extends { remove(params: Row): Promise<unknown> }>(
  strapi: OnDeleteStrapi,
  service: S,
  rules: OnDeleteRules,
): S => {
  const dependents = Object.prototype.hasOwnProperty.call(rules, USER_UID)
    ? rules[USER_UID]
    : undefined;
  if (dependents === undefined) return service;
  return {
    ...service,
    remove: (params: Row) =>
      inTransaction(strapi, async () => {
        const accounts = await locked(
          strapi,
          strapi.db.queryBuilder(USER_UID).select(["documentId"]).where(params),
        );
        for (const account of accounts)
          await applyRules(
            strapi,
            dependents,
            USER_UID,
            String(account.documentId),
            undefined,
            async () => undefined,
            false,
          );
        return service.remove(params);
      }),
  };
};

/** A locale's delete under way: its code, and how many entries of each guarded type it may remove. */
const localeDeletion = new AsyncLocalStorage<{ code: string; handled: Map<string, number> }>();

/** The databases' lifecycles the locale's delete watches deleteMany on. */
const watched = new WeakSet<object>();

/**
 * i18n's own delete removes every entry in the locale with one deleteMany for each type with
 * locales, unbounded: one another request added after the rules were applied would go without
 * them (its restrict dependents unlinked). After each such deleteMany of a guarded type, the count
 * it removed must be the entries the rules were applied to, which the delete holds locked; any
 * other refuses the whole delete (409), rolled back.
 */
const watchLocaleDeletes = (strapi: OnDeleteStrapi): void => {
  const { lifecycles } = strapi.db;
  if (watched.has(lifecycles)) return;
  watched.add(lifecycles);
  lifecycles.subscribe({
    async afterDeleteMany({ model, params, result }) {
      const deletion = localeDeletion.getStore();
      const handled = deletion?.handled.get(model.uid);
      if (handled === undefined || params.where?.locale !== deletion!.code) return;
      // More than the rules were applied to: an entry another request added after the last read.
      if (Number((result as { count?: unknown } | undefined)?.count) !== handled)
        throw httpConflict(CHANGED_MESSAGE);
    },
  });
};

/**
 * i18n's locales service with its delete guarded: an administrator's delete of a locale
 * (Settings > Internationalization) deletes every entry in it, of each type with locales, through
 * the query engine, past the document service. The rules apply first to each document with an
 * entry in the locale, as to a delete of that locale: restrict refuses (409) while an entry links
 * to one, and cascade applies where it is the document's last locale; all in one transaction, so
 * a refusal deletes nothing. An entry of a guarded type i18n's delete removes past them (another
 * request's, added after the last read) refuses it too (409, "changed"): see watchLocaleDeletes.
 */
export const guardedLocaleService = <
  S extends {
    findById(id: number): Promise<{ code?: unknown } | null>;
    delete(params: { id: number }): Promise<unknown>;
    count?(params?: Row): Promise<number>;
  },
>(
  strapi: OnDeleteStrapi,
  service: S,
  rules: OnDeleteRules,
): S => {
  // The delete's transaction, which i18n's own delete sends a metrics event inside of without
  // waiting for it: the event's count of the locales waits for the transaction to end (and then
  // runs apart from it), rather than run on it once it has.
  let deleting: Promise<unknown> = Promise.resolve();
  const remove = (params: { id: number }) =>
    inTransaction(strapi, async () => {
      const deleted = await service.findById(params.id);
      if (deleted === null || deleted === undefined) return service.delete(params);
      const code = String(deleted.code);
      const guarded = Object.entries(rules).filter(([uid]) => localized(strapi, uid));
      const done = new Map(guarded.map(([uid]) => [uid, new Set<string>()]));
      // Until a pass finds no document the rules were not applied to: a cascade may delete
      // entries of a type already read, and another request may add one before its lock.
      for (;;) {
        const handled = new Map<string, number>();
        let found = false;
        for (const [uid, dependents] of guarded) {
          const entries = await locked(
            strapi,
            strapi.db.queryBuilder(uid).select(["documentId"]).where({ locale: code }),
          );
          handled.set(uid, entries.length);
          for (const documentId of new Set(entries.map((e) => String(e.documentId)))) {
            if (done.get(uid)!.has(documentId)) continue;
            done.get(uid)!.add(documentId);
            found = true;
            await applyRules(
              strapi,
              dependents,
              uid,
              documentId,
              code,
              async () => undefined,
              false,
            );
          }
        }
        if (!found) {
          watchLocaleDeletes(strapi);
          return localeDeletion.run({ code, handled }, () => service.delete(params));
        }
      }
    });
  const { count } = service;
  return {
    ...service,
    delete: (params: { id: number }) => {
      // Guarded twice (by a project's copy of the i18n extension and by camis's safeguards), the
      // outer guard has applied the rules, and the one transaction is its own: a second within it
      // would keep hold of it once it ended, for the metrics event to run on.
      if (localeDeletion.getStore() !== undefined) return service.delete(params);
      const removed = remove(params);
      deleting = removed.catch(() => undefined);
      return removed;
    },
    ...(count === undefined
      ? {}
      : {
          count: async (params?: Row) => {
            if (strapi.db.inTransaction()) await deleting;
            return count.call(service, params);
          },
        }),
  };
};
