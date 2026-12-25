// A user deleting their own account (DELETE /api/users/me), copied into each generated Strapi
// project as src/permissions/account-deletion.ts. The generated
// src/extensions/users-permissions/strapi-server.ts routes it as users-permissions' user.destroyMe
// behind the plugin's own rateLimit. It reads no id: the account is the session's.

import { errors } from "@strapi/utils";

/** The content type uid of each type whose rows a user owns → its fields a grant assigns. */
export type OwnedRelations = Record<string, readonly string[]>;

interface Query {
  findOne(params: { where: Record<string, unknown> }): Promise<Record<string, unknown> | null>;
  findMany(params: Record<string, unknown>): Promise<Record<string, unknown>[]>;
}

/** Strapi's query builder, which joins the transaction under way. */
interface RowQuery {
  select(columns: string[]): RowQuery;
  where(where: Record<string, unknown>): RowQuery;
  forUpdate(): RowQuery;
  execute(): Promise<unknown>;
}

interface StrapiServices {
  db: {
    query(uid: string): Query;
    queryBuilder(uid: string): RowQuery;
    transaction<T>(
      work: (scope: { trx: { raw(sql: string): PromiseLike<unknown> } }) => Promise<T>,
    ): Promise<T>;
    inTransaction(): boolean;
    dialect: { client: string };
  };
  documents(uid: string): { delete(params: Record<string, unknown>): Promise<unknown> };
  plugin(name: string): {
    service(name: string): {
      validatePassword?(password: string, hash: string): Promise<boolean>;
      remove?(params: { id: unknown }): Promise<Record<string, unknown>>;
    };
  };
  contentAPI: {
    sanitize: { output(data: unknown, schema: unknown, options: unknown): Promise<unknown> };
  };
  getModel(uid: string): unknown;
}

interface AccountContext {
  state: { user?: { id: unknown }; auth?: unknown };
  request: { body?: unknown };
  req: AsyncIterable<Buffer> & {
    headers: Record<string, string | string[] | undefined>;
    readableEnded?: boolean;
  };
  is(...types: string[]): string | false | null;
  throw(status: number, message: string): never;
  unauthorized(message?: string): unknown;
  send(body: unknown, status?: number): unknown;
}

const USER_UID = "plugin::users-permissions.user";

/** The most a body may hold: a password and little else. */
export const MAX_BODY_BYTES = 16 * 1024;

/** The answer change-password gives a wrong current password, for a missing one too. */
export const WRONG_PASSWORD = "The provided current password is invalid";

/**
 * Whether the password is asked: on unless CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD is false or 0
 * (any case), the same reading as the strapi-php target's.
 */
export const requiresPassword = (value: string | undefined): boolean =>
  !["false", "(false)", "0"].includes((value ?? "").trim().toLowerCase());

const hasBody = (headers: AccountContext["req"]["headers"]): boolean =>
  headers["transfer-encoding"] !== undefined || Number(headers["content-length"] ?? 0) > 0;

/**
 * The request's JSON body. koa-body leaves a DELETE body unread, so it is read here, JSON only
 * (415 otherwise) and bounded (413); a body a project's own parser already read is taken as it is.
 * A body that is not a JSON object reads as none.
 */
export const readBody = async (ctx: AccountContext): Promise<Record<string, unknown>> => {
  const parsed = ctx.request.body;
  const object = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  if (!hasBody(ctx.req.headers)) return object(parsed);
  if (!ctx.is("json", "+json")) ctx.throw(415, "Unsupported Media Type");
  if (ctx.req.readableEnded === true) return object(parsed);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of ctx.req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) ctx.throw(413, "Payload Too Large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") return object(parsed);
  try {
    return object(JSON.parse(text));
  } catch {
    return {};
  }
};

/** The rows the user owns of one type, as the documents they belong to. */
const ownedDocuments = async (
  strapi: StrapiServices,
  uid: string,
  fields: readonly string[],
  userId: unknown,
): Promise<string[]> => {
  const rows = await strapi.db.query(uid).findMany({
    where: { $or: fields.map((field) => ({ [field]: { id: userId } })) },
    select: ["documentId"],
  });
  return [...new Set(rows.map((row) => String(row.documentId)))];
};

/**
 * Holds the user's row until the transaction ends, before anything else in it is read or written:
 * a sign-in, a refresh or a change of the account then waits, or was first and is seen.
 */
const holdAccount = async (strapi: StrapiServices, userId: unknown): Promise<void> => {
  const account = strapi.db.queryBuilder(USER_UID).select(["id"]).where({ id: userId });
  // SQLite runs one transaction at a time, and has no such lock.
  await (strapi.db.dialect.client === "sqlite" ? account : account.forUpdate()).execute();
};

/** How often a deletion the database gave up for another transaction is begun. */
const ATTEMPTS = 5;

/** A short wait, longer each attempt and apart for each deletion, so two do not meet again. */
const backOff = (attempt: number): Promise<void> =>
  new Promise((done) => setTimeout(done, attempt * (10 + Math.random() * 40)));

/** Whether the database gave the work up over a lock, or over what another transaction wrote. */
const metAnother = (error: unknown): boolean =>
  ["40P01", "40001", "55P03", "ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(
    String((error as { code?: unknown } | null)?.code),
  );

/**
 * Every row the user owns (each document's every version and locale, through the document
 * service, as the content API deletes one), then the user, whose service's remove ends its
 * sessions, in one transaction: Strapi 5's queries join the transaction their callback runs in.
 * On PostgreSQL its own is at read committed, whatever the server's default: at repeatable read
 * its snapshot is from before the wait for the row, and a session refreshed meanwhile fails it.
 *
 * A write that sets an owned row's owner again holds that row and then wants the user's, the other
 * way round, and the database gives one of the two up. The deletion then begins again, while the
 * transaction is its own; otherwise, or when it keeps being the one, it asks to be sent again. The
 * project's delete hooks run again with each attempt, up to five times: what one does in the
 * database is undone with the attempt, what it does elsewhere (a mail, a request) is not.
 */
export const deleteAccount = async (
  strapi: StrapiServices,
  owned: OwnedRelations,
  userId: unknown,
): Promise<Record<string, unknown>> => {
  const own = !strapi.db.inTransaction();
  const remove = () =>
    strapi.db.transaction(async ({ trx }) => {
      if (own && strapi.db.dialect.client === "postgres")
        await trx.raw("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      await holdAccount(strapi, userId);
      for (const [uid, fields] of Object.entries(owned)) {
        for (const documentId of await ownedDocuments(strapi, uid, fields, userId))
          await strapi.documents(uid).delete({ documentId, locale: "*" });
      }
      return strapi.plugin("users-permissions").service("user").remove!({ id: userId });
    });
  for (let attempt = 1; ; attempt += 1)
    try {
      return await remove();
    } catch (error) {
      if (!metAnother(error)) throw error;
      if (!own || attempt === ATTEMPTS)
        throw new errors.ApplicationError("The account was changed at the same time: try again");
      await backOff(attempt);
    }
};

/** users-permissions' user.destroyMe: the session's own account, with the rows it owns. */
export const accountDeletion =
  (owned: OwnedRelations) =>
  async (ctx: AccountContext): Promise<unknown> => {
    const strapi = (globalThis as unknown as { strapi: StrapiServices }).strapi;
    const session = ctx.state.user;
    if (session === undefined) return ctx.unauthorized();
    // Read whether or not the password is asked, so a body that is not JSON is refused alike.
    const { password } = await readBody(ctx);
    if (requiresPassword(process.env.CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD)) {
      const user = await strapi.db.query(USER_UID).findOne({ where: { id: session.id } });
      const hash = user?.password;
      const matches =
        typeof password === "string" &&
        typeof hash === "string" &&
        (await strapi.plugin("users-permissions").service("user").validatePassword!(
          password,
          hash,
        ));
      // ValidationError, as change-password answers a wrong current password.
      if (!matches)
        return ctx.send(
          {
            data: null,
            error: { status: 400, name: "ValidationError", message: WRONG_PASSWORD, details: {} },
          },
          400,
        );
    }
    const removed = await deleteAccount(strapi, owned, session.id);
    return ctx.send(
      await strapi.contentAPI.sanitize.output(removed, strapi.getModel(USER_UID), {
        auth: ctx.state.auth,
      }),
    );
  };
