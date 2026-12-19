// A relation's onDelete on Strapi (issue #155), copied into each generated project whose IR states
// restrict or cascade as src/on-delete/guard.ts. Strapi keeps relations in link tables whose rows go
// with either entry, so on its own a delete only unlinks what links to the entry. src/index.ts
// registers guardDeletes as a document service middleware, which every delete through Strapi
// passes (the content API's core service, the Content Manager's single and bulk deletes, account
// deletion's documents and code calling strapi.documents()); the users-permissions extension wraps
// the user service's remove, which deletes an account through the query engine.
//
// What a delete applies, as the Filament target's GuardsDependents does: `restrict` refuses it
// with 409 while any entry (any version or locale) links to it, and `cascade` deletes each
// document that links to it first, through the document service, so each one's own rules apply,
// whatever the caller may do to it: the option makes them part of this entry. It all runs in the
// delete's transaction, so a refusal anywhere leaves everything as it was. A delete of one locale
// while another remains is not the entry's: restrict still refuses it while an entry links to a
// locale it deletes (Strapi would unlink it), but nothing cascades. Unpublishing and discarding a
// draft remove one version, not the entry, and are left alone. A delete whose filters leave part
// of the entry it cascaded from is refused (400) and rolled back.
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

/** How many linking entries a cascade reads at a time. */
export const BATCH_SIZE = 100;

interface Query {
  count(params: { where: Record<string, unknown> }): Promise<number>;
  findMany(params: Record<string, unknown>): Promise<Record<string, unknown>[]>;
}

interface DocumentContext {
  uid: string;
  action: string;
  params: Record<string, unknown>;
}

type DocumentMiddleware = (ctx: DocumentContext, next: () => Promise<unknown>) => Promise<unknown>;

interface TypeModel {
  options?: { draftAndPublish?: boolean };
  pluginOptions?: { i18n?: { localized?: boolean } };
}

export interface OnDeleteStrapi {
  db: { query(uid: string): Query; transaction<T>(work: () => Promise<T>): Promise<T> };
  documents: ((uid: string) => { delete(params: Record<string, unknown>): Promise<unknown> }) & {
    use(middleware: DocumentMiddleware): unknown;
  };
  getModel(uid: string): TypeModel | undefined;
  plugin(name: string): { service(name: string): { getDefaultLocale?(): Promise<string> } };
}

/**
 * The refusal: Strapi's errors middleware answers an HttpError with its status and Strapi's error
 * body, as `{ data: null, error: { status: 409, name: "HttpError", message, details: {} } }`, the
 * body the Filament target's Strapi API style gives. http-errors' HttpError cannot be constructed;
 * http-errors makes its own errors the same way, an Error given its prototype.
 */
export const conflict = (): Error => {
  const error = Object.assign(new Error(CONFLICT_MESSAGE), {
    name: "HttpError",
    status: 409,
    statusCode: 409,
    expose: true,
    details: {},
  });
  Object.setPrototypeOf(error, errors.HttpError.prototype);
  return error;
};

/** The documents one delete has reached, by type and documentId; shared along its cascade. */
const reachedByDelete = new AsyncLocalStorage<Set<string>>();

const reachedKey = (uid: string, documentId: string): string => `${uid}:${documentId}`;

const localized = (strapi: OnDeleteStrapi, uid: string): boolean =>
  strapi.getModel(uid)?.pluginOptions?.i18n?.localized === true;

/**
 * The locales a delete removes while another locale of the document remains, or undefined when
 * it removes the document whole (a type without locales, every locale, or the last one left).
 * Strapi's deleteDocument deletes the default locale when the delete names none.
 */
const partialLocales = async (
  strapi: OnDeleteStrapi,
  uid: string,
  documentId: string,
  locale: unknown,
): Promise<string[] | undefined> => {
  if (!localized(strapi, uid) || locale === "*") return undefined;
  const locales =
    locale === undefined || locale === null || locale === ""
      ? [await strapi.plugin("i18n").service("locales").getDefaultLocale!()]
      : (Array.isArray(locale) ? locale : [locale]).map(String);
  const kept = await strapi.db
    .query(uid)
    .count({ where: { documentId, locale: { $notIn: locales } } });
  return kept === 0 ? undefined : locales;
};

/** Refuses the delete while an entry of a restricting relation links to an entry it removes. */
const restrict = async (
  strapi: OnDeleteStrapi,
  dependent: Dependent,
  documentId: string,
  locales: string[] | undefined,
): Promise<void> => {
  const deleted = locales === undefined ? { documentId } : { documentId, locale: { $in: locales } };
  const linked = await strapi.db
    .query(dependent.uid)
    .count({ where: { [dependent.field]: deleted } });
  if (linked > 0) throw conflict();
};

/**
 * Deletes each document of a cascading relation that links to the document, every version and
 * locale, through the document service. Its entries are read a batch at a time by id, so a delete
 * further along, which removes rows already read, does not move the next batch.
 */
const cascade = async (
  strapi: OnDeleteStrapi,
  dependent: Dependent,
  documentId: string,
  reached: Set<string>,
): Promise<void> => {
  const done = new Set<string>();
  for (let after = 0; ; ) {
    const rows = await strapi.db.query(dependent.uid).findMany({
      where: { [dependent.field]: { documentId }, id: { $gt: after } },
      select: ["id", "documentId"],
      orderBy: { id: "asc" },
      limit: BATCH_SIZE,
    });
    if (rows.length === 0) return;
    after = Number(rows[rows.length - 1]!.id);
    for (const row of rows) {
      const linking = String(row.documentId);
      // One this delete has reached is being deleted already, further up.
      if (done.has(linking) || reached.has(reachedKey(dependent.uid, linking))) continue;
      done.add(linking);
      await strapi.documents(dependent.uid).delete({ documentId: linking, locale: "*" });
    }
  }
};

/** Applies the type's rules to a delete of the document (in `locale`), then lets it go on. */
const applyRules = <T>(
  strapi: OnDeleteStrapi,
  dependents: readonly Dependent[],
  uid: string,
  documentId: string,
  locale: unknown,
  remove: () => Promise<T>,
  /** Whether `remove` deletes the entry, so what it leaves of the entry is checked. */
  removes = true,
): Promise<T> => {
  const run = async (reached: Set<string>): Promise<T> => {
    const locales = await partialLocales(strapi, uid, documentId, locale);
    for (const d of dependents)
      if (d.onDelete === "restrict") await restrict(strapi, d, documentId, locales);
    const cascades = locales === undefined && dependents.some((d) => d.onDelete === "cascade");
    if (cascades) {
      reached.add(reachedKey(uid, documentId));
      for (const d of dependents)
        if (d.onDelete === "cascade") await cascade(strapi, d, documentId, reached);
    }
    const removed = await remove();
    // A delete's filters narrow which entries Strapi deletes; one that left part of the entry
    // after its dependents went is refused, and the transaction takes the cascade back.
    if (removes && cascades && (await strapi.db.query(uid).count({ where: { documentId } })) > 0)
      throw new errors.ValidationError(PARTIAL_DELETE_MESSAGE);
    return removed;
  };
  return strapi.db.transaction(() => {
    const reached = reachedByDelete.getStore();
    if (reached !== undefined) return run(reached);
    const fresh = new Set<string>();
    return reachedByDelete.run(fresh, () => run(fresh));
  });
};

/** The document service middleware that applies the rules to each delete of a type they name. */
export const onDeleteMiddleware =
  (strapi: OnDeleteStrapi, rules: OnDeleteRules): DocumentMiddleware =>
  async (ctx, next) => {
    const dependents = Object.prototype.hasOwnProperty.call(rules, ctx.uid)
      ? rules[ctx.uid]
      : undefined;
    const documentId = ctx.params.documentId;
    if (ctx.action !== "delete" || dependents === undefined || typeof documentId !== "string")
      return next();
    // Strapi refuses to delete only the draft of a type with drafts; nothing is deleted.
    if (ctx.params.status === "draft" && strapi.getModel(ctx.uid)?.options?.draftAndPublish)
      return next();
    return applyRules(strapi, dependents, ctx.uid, documentId, ctx.params.locale, next);
  };

/** Registers the middleware; src/index.ts calls it in register(), before any delete can run. */
export const guardDeletes = (strapi: OnDeleteStrapi, rules: OnDeleteRules): void => {
  strapi.documents.use(onDeleteMiddleware(strapi, rules));
};

const USER_UID = "plugin::users-permissions.user";

/**
 * users-permissions' user service with its remove guarded: it deletes the accounts its `where`
 * names through the query engine (DELETE /api/users/:id, and account deletion's DELETE
 * /api/users/me), past the document service, so the rules into the user apply here.
 */
export const guardedUserService = <
  S extends { remove(params: Record<string, unknown>): Promise<unknown> },
>(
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
    remove: (params: Record<string, unknown>) =>
      strapi.db.transaction(async () => {
        const accounts = await strapi.db
          .query(USER_UID)
          .findMany({ where: params, select: ["documentId"] });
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
