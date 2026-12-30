// The sessions of an account on Strapi (issue #159), copied into each generated project as
// src/accounts/sessions.ts. A credential change (a write that changes an account's password, or its
// address compared without case) ends every session the account has, whoever makes it, and no
// sign-in, refresh token or second change racing it outlives it.
//
// users-permissions' default token is stateless: there is no session to delete. An account whose
// credentials have changed therefore has a random stamp, in a table of its own; a token carries
// the stamp its account had, and is accepted only while the account still has it. An account
// without one takes tokens that carry none, so those issued before this code ran go on working
// until the first change. No clock is compared. With jwtManagement "refresh" Strapi keeps a row a
// session: the change deletes them, and an access token is accepted only while its session's exists.
// A refresh leaves its session's row, naming the one that follows it, so a sign-in is a chain of
// them; ending any one of them, as a logout does, ends the chain.
//
// A request that signs in learns its account's stamp along with the row whose password it checks:
// the stamp is read after the row, and then the row again, so the two belong together if the row
// still has that password and address (a password's stored form never returns to an earlier one,
// its salt being random). The token carries the stamp learned, not the one current when it is
// issued. A request let in by a token learned the stamp that token was good for. What writes on the
// strength of either (a session, a new password, an edit or removal of the caller's own account)
// first locks the user's row, which the change holds locked too, and goes on only if the stamp is
// still the one learned.
//
// A lock alone does not show in a snapshot taken before it: at repeatable read PostgreSQL lets a
// change that waited for a sign-in delete the sessions of its snapshot, and miss the new one. So
// what creates a session, or ends them all by itself, also writes the row there, which refuses a
// transaction that cannot see why.
//
// The table is a model like Strapi's own core store, not a content type or an attribute of the
// user: a data transfer compares both between projects, and refuses one the other side lacks.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { errors } from "@strapi/utils";

const USER_UID = "plugin::users-permissions.user";
const SESSION_UID = "admin::session";
const ORIGIN = "users-permissions";

/** The stamps' table, one row per account whose credentials have changed. */
export const STAMPS_MODEL = {
  uid: "camis::account-stamp",
  singularName: "camis_account_stamps",
  tableName: "camis_account_stamps",
  attributes: {
    id: { type: "increments" },
    account: { type: "integer", column: { unique: true } },
    stamp: { type: "string" },
  },
};

type Row = Record<string, unknown>;

interface Query {
  findMany(params: Row): Promise<Row[]>;
  create(params: { data: Row }): Promise<unknown>;
  updateMany(params: { where: Row; data: Row }): Promise<{ count: number }>;
  deleteMany(params: { where: Row }): Promise<unknown>;
}

/** Strapi's query builder: runs no lifecycles, and joins the transaction under way. */
interface RowQuery {
  select(columns: string[] | "*"): RowQuery;
  where(where: Row | undefined): RowQuery;
  first(): { execute(options: { mapResults: false }): Promise<Row | null | undefined> };
  update(data: Row): RowQuery;
  forUpdate(): RowQuery;
  execute(): Promise<Row[]>;
}

/** The query engine's event around a call on the user. */
interface UserEvent {
  /** One object from a call's before to its after. */
  params: { where?: Row; data?: Row };
  result?: unknown;
}

interface Sessions {
  generateRefreshToken(userId: string, deviceId?: string, options?: Row): Promise<unknown>;
  rotateRefreshToken(refreshToken: string): Promise<unknown>;
  validateAccessToken(token: string): { payload: { sessionId?: string } | null };
  validateRefreshToken(token: string): Promise<{ isValid: boolean }>;
  invalidateRefreshToken(userId: string, deviceId?: string): Promise<unknown>;
  revokeSessionById(userId: string, sessionId: string): Promise<boolean>;
  isSessionActive(sessionId: string): Promise<boolean>;
}

export interface AccountsStrapi {
  db: {
    query(uid: string): Query;
    queryBuilder(uid: string): RowQuery;
    transaction<T>(
      work: (scope: { trx: { raw(sql: string): PromiseLike<unknown> } }) => Promise<T>,
    ): Promise<T>;
    inTransaction(): boolean;
    lifecycles: { subscribe(subscriber: Row): unknown };
    dialect: { client: string };
  };
  documents: {
    use(
      middleware: (call: { uid: string; action: string }, next: () => unknown) => unknown,
    ): unknown;
  };
  get(name: "models"): { add(model: typeof STAMPS_MODEL): unknown };
  get(name: "services" | "controllers"): {
    extend(uid: string, wrap: (current: Row) => object): unknown;
  };
  config: { get(key: string, fallback?: unknown): unknown };
  requestContext: { get(): object | undefined };
  sessionManager: ((origin: string) => Sessions) & { hasOrigin(origin: string): boolean };
  log: { warn(message: string): unknown };
}

/** The user service's methods the runtime calls or wraps. */
interface UserService {
  edit(id: unknown, params?: Row): Promise<unknown>;
  remove(params: Row): Promise<unknown>;
}

interface JwtService {
  issue(payload: Row, options?: Row): unknown;
  verify(token: string): Promise<Row | undefined>;
}

/** A stamp no account has: that of a row that changed between its reading and the stamp's. */
const CHANGED = "changed";

/** The stamps each request has learned, by account. */
const learnedBy = new WeakMap<object, Map<string, string | null>>();

/** The account whose token let each request in. */
const callers = new WeakMap<object, string>();

/** Set while an action of users-permissions' auth controller runs: it acts on a credential. */
const authenticating = new AsyncLocalStorage<boolean>();

/**
 * The account whose change the user service is making, already renewed: its one write is not
 * another. Work a hook leaves behind keeps this context, so it holds for that write alone.
 */
const renewing = new AsyncLocalStorage<{ account: string; written: boolean }>();

const learned = (strapi: AccountsStrapi): Map<string, string | null> | undefined => {
  const request = strapi.requestContext.get();
  if (request === undefined) return undefined;
  let stamps = learnedBy.get(request);
  if (stamps === undefined) learnedBy.set(request, (stamps = new Map()));
  return stamps;
};

/**
 * In the transaction under way, or in one of its own: at read committed on PostgreSQL, whatever
 * the server's default, so what it reads after a lock it waited for is what was committed.
 */
const inTransaction = <T>(strapi: AccountsStrapi, work: () => Promise<T>): Promise<T> =>
  strapi.db.inTransaction()
    ? work()
    : strapi.db.transaction(async ({ trx }) => {
        if (strapi.db.dialect.client === "postgres")
          await trx.raw("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
        return work();
      });

const CREDENTIALS = ["id", "email", "password"];

/** The accounts a call on many finds, with their credentials. */
const matching = (strapi: AccountsStrapi, where: Row | undefined): Promise<Row[]> =>
  strapi.db.queryBuilder(USER_UID).select(CREDENTIALS).where(where).execute();

/** The one account a call on one writes, found as Strapi's query engine then finds it. */
const matched = async (strapi: AccountsStrapi, where: Row | undefined): Promise<Row[]> => {
  const row = await strapi.db
    .queryBuilder(USER_UID)
    .select("*")
    .where(where)
    .first()
    .execute({ mapResults: false });
  return row ? [row] : [];
};

/** A lock or write refused because another transaction was first: what asked may ask again. */
const CONFLICTS: readonly unknown[] = [
  "40001",
  "40P01",
  "ER_LOCK_DEADLOCK",
  "ER_LOCK_WAIT_TIMEOUT",
];

const orConflict = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    if (!CONFLICTS.includes((error as { code?: unknown }).code)) throw error;
    throw new errors.ApplicationError("The account was changed at the same time: try again");
  }
};

/** Holds the accounts' rows until the transaction ends, as they are committed. */
const locked = async (strapi: AccountsStrapi, ids: readonly unknown[]): Promise<Row[]> => {
  if (ids.length === 0) return [];
  const { client } = strapi.db.dialect;
  const query = strapi.db
    .queryBuilder(USER_UID)
    .select(CREDENTIALS)
    .where({ id: { $in: ids } });
  // SQLite runs one transaction at a time, and has no such lock.
  return orConflict((client === "sqlite" ? query : query.forUpdate()).execute());
};

/** Writes an account's held row as it is, so a snapshot from before cannot pass for the present. */
const touch = async (strapi: AccountsStrapi, id: unknown): Promise<void> => {
  if (strapi.db.dialect.client === "postgres")
    await strapi.db.queryBuilder(USER_UID).update({ id }).where({ id }).execute();
};

const currentStamps = async (
  strapi: AccountsStrapi,
  ids: readonly unknown[],
): Promise<Map<string, string>> => {
  const rows = await strapi.db
    .query(STAMPS_MODEL.uid)
    .findMany({ where: { account: { $in: ids } } });
  return new Map(rows.map((row) => [String(row.account), String(row.stamp)]));
};

const currentStamp = async (strapi: AccountsStrapi, id: unknown): Promise<string | null> =>
  (await currentStamps(strapi, [id])).get(String(id)) ?? null;

/** Work in a transaction that holds an account's row, given that row and the account's stamp. */
const holding = <T>(
  strapi: AccountsStrapi,
  id: unknown,
  work: (user: Row | undefined, stamp: string | null) => Promise<T>,
): Promise<T> => {
  const joined = strapi.db.inTransaction();
  return inTransaction(strapi, async () => {
    const [user] = await locked(strapi, [id]);
    if (user === undefined) return work(undefined, null);
    if (!joined || strapi.db.dialect.client !== "mysql")
      return work(user, await currentStamp(strapi, user.id));
    // MySQL's repeatable read shows a plain read what was there when the caller's transaction
    // first read, however long ago; a locking one, what is committed.
    const [row] = await orConflict(
      strapi.db
        .queryBuilder(STAMPS_MODEL.uid)
        .select(["stamp"])
        .where({ account: user.id })
        .forUpdate()
        .execute(),
    );
    return work(user, row === undefined ? null : String(row.stamp));
  });
};

/** Learns the stamps that go with user rows this request has just read, the first time it does. */
const learn = async (strapi: AccountsStrapi, rows: readonly Row[]): Promise<void> => {
  const stamps = learned(strapi);
  if (stamps === undefined) return;
  const fresh = rows.filter((row) => row.id !== undefined && !stamps.has(String(row.id)));
  if (fresh.length === 0) return;
  const ids = fresh.map((row) => row.id);
  const current = await currentStamps(strapi, ids);
  const now = new Map((await matching(strapi, { id: { $in: ids } })).map((u) => [String(u.id), u]));
  for (const row of fresh) {
    const id = String(row.id);
    const same = (key: "email" | "password"): boolean =>
      !(key in row) || row[key] === now.get(id)?.[key];
    stamps.set(id, same("email") && same("password") ? (current.get(id) ?? null) : CHANGED);
  }
};

/** Gives the account, its row held, another stamp. */
const renew = async (strapi: AccountsStrapi, id: unknown, stamp: string): Promise<void> => {
  const stamps = strapi.db.query(STAMPS_MODEL.uid);
  const replace = () => stamps.updateMany({ where: { account: id }, data: { stamp } });
  if ((await currentStamp(strapi, id)) !== null) return void (await replace());
  // Not an update first: finding no row, it would lock the gap that another account's first stamp
  // goes into, on MySQL, and two such would refuse each other.
  try {
    await stamps.create({ data: { account: id, stamp } });
  } catch (error) {
    // Read from a snapshot taken before another change gave the account its first one.
    if (strapi.db.dialect.client !== "mysql" || (await replace()).count === 0) throw error;
  }
};

/** Ends the sessions of an account whose row is held. */
const end = async (strapi: AccountsStrapi, id: unknown): Promise<void> => {
  const stamp = randomBytes(16).toString("base64url");
  await orConflict(renew(strapi, id, stamp));
  // The rows themselves, not through the session manager's own method: that one writes the
  // account's row again, and a call on one of several its filter finds would then write another.
  if (strapi.sessionManager.hasOrigin(ORIGIN))
    await strapi.db
      .query(SESSION_UID)
      .deleteMany({ where: { userId: String(id), origin: ORIGIN } });
  // The request that made the change goes on with the account as it now is.
  learned(strapi)?.set(String(id), stamp);
};

/**
 * Ends every session of an account: a new stamp, so no token issued so far is accepted, and no
 * session row left. In one transaction that holds the user's row, as whatever creates a session
 * does.
 */
export const endSessions = (strapi: AccountsStrapi, userId: unknown): Promise<void> =>
  holding(strapi, userId, async (user) => {
    if (user === undefined) return;
    await touch(strapi, user.id);
    await end(strapi, user.id);
  });

const folded = (address: unknown): unknown =>
  typeof address === "string" ? address.toLowerCase() : address;

const changesAddress = (data: Row, user: Row): boolean =>
  data.email !== undefined && folded(data.email) !== folded(user.email);

const changesCredentials = (data: Row, user: Row): boolean =>
  (data.password !== undefined && data.password !== user.password) || changesAddress(data, user);

/** The codes mailed before a change go with it: each was sent for the credentials replaced. */
const clearCodes = (data: Row, changed: readonly Row[]): void => {
  if (changed.length > 0 && data.resetPasswordToken === undefined) data.resetPasswordToken = null;
  if (changed.some((user) => changesAddress(data, user)) && data.confirmationToken === undefined)
    data.confirmationToken = null;
};

const refusal = (params: Row): Error => {
  if (params.resetPasswordToken === null)
    return new errors.ValidationError("Incorrect code provided");
  return new errors.ValidationError(
    params.password === undefined ? "Invalid token" : "The provided current password is invalid",
  );
};

/**
 * Refuses a write of an account by a request that rests on what a change has ended since: the
 * credential or code the auth controller checked, or the token that let the account's owner in.
 */
const refuseEnded = (
  strapi: AccountsStrapi,
  id: unknown,
  stamp: string | null,
  params: Row = {},
): void => {
  const known = learned(strapi)?.get(String(id));
  if (known === undefined || known === stamp) return;
  if (authenticating.getStore() === true) throw refusal(params);
  if (callers.get(strapi.requestContext.get()!) === String(id))
    throw new errors.UnauthorizedError("Invalid credentials");
};

/** The user service, its edit one transaction with what it ends. */
const guardedUserService = <S extends UserService>(strapi: AccountsStrapi, user: S): S => ({
  ...user,
  edit(id: unknown, params: Row = {}) {
    return holding(strapi, id, async (row, stamp) => {
      if (row === undefined) return user.edit.call(this, id, params);
      refuseEnded(strapi, row.id, stamp, params);
      const data = { ...params };
      if (!changesCredentials(data, row)) return user.edit.call(this, id, data);
      clearCodes(data, [row]);
      await end(strapi, row.id);
      return renewing.run({ account: String(row.id), written: false }, () =>
        user.edit.call(this, id, data),
      );
    });
  },
  remove(params: Row = {}) {
    if (params.id === undefined || params.id === null) return user.remove.call(this, params);
    return holding(strapi, params.id, async (row, stamp) => {
      if (row !== undefined) refuseEnded(strapi, row.id, stamp);
      return user.remove.call(this, params);
    });
  },
});

const refreshes = (strapi: AccountsStrapi): boolean =>
  strapi.config.get("plugin::users-permissions.jwtManagement", "legacy-support") === "refresh";

/** The jwt service, its tokens carrying their account's stamp and accepted only while it is current. */
const guardedJwtService = <S extends JwtService>(strapi: AccountsStrapi, jwt: S): S => ({
  ...jwt,
  issue(payload: Row, options?: Row) {
    // Strapi signs a session's tokens itself; the session's row is what a change ends.
    if (refreshes(strapi)) return jwt.issue(payload, options);
    const plain = typeof payload.toJSON === "function" ? (payload.toJSON() as Row) : payload;
    if (plain.id === undefined || plain.id === null) return jwt.issue(payload, options);
    const stamp = learned(strapi)?.get(String(plain.id));
    if (stamp === undefined)
      // It returns the token itself, not a promise, so the stamp cannot be read here.
      strapi.log.warn(
        "camis: a token was issued for an account this request had not read, so it is refused if the account's credentials ever changed: read the account (strapi.db.query(...).findOne) in the request before issuing its token.",
      );
    return jwt.issue(stamp ? { ...plain, stamp } : payload, options);
  },
  async verify(token: string) {
    const payload = await jwt.verify.call(this, token);
    const account = payload?.id;
    // Read before the token is found good and the request reads the user, so a change since either
    // leaves the account another.
    const stamp =
      account === undefined || account === null ? null : await currentStamp(strapi, account);
    if (refreshes(strapi)) {
      const sessions = strapi.sessionManager(ORIGIN);
      const sessionId = sessions.validateAccessToken(token).payload?.sessionId;
      if (sessionId === undefined || !(await sessions.isSessionActive(sessionId)))
        throw new Error("Invalid token.");
    }
    if (account === undefined || account === null) return payload;
    if (!refreshes(strapi) && (payload!.stamp ?? null) !== stamp) throw new Error("Invalid token.");
    const stamps = learned(strapi);
    if (stamps !== undefined) {
      if (!stamps.has(String(account))) stamps.set(String(account), stamp);
      callers.set(strapi.requestContext.get()!, String(account));
    }
    return payload;
  },
});

/** The largest id of an account: its column's, past which PostgreSQL refuses the query itself. */
const MAX_ID = 2_147_483_647;

interface Named {
  account?: number;
  sessionId?: string;
}

/**
 * The account and the session a refresh token names, unverified: neither for a value that names
 * none, so that nothing a forged token holds reaches a query.
 */
const namedBy = (refreshToken: string): Named => {
  try {
    const { userId, sessionId } = JSON.parse(
      Buffer.from(String(refreshToken).split(".")[1] ?? "", "base64").toString("utf8"),
    ) as { userId?: unknown; sessionId?: unknown };
    const known = typeof userId === "string" || typeof userId === "number";
    const account = known && /^[0-9]+$/.test(String(userId)) ? Number(userId) : undefined;
    return {
      ...(account !== undefined && account <= MAX_ID ? { account } : {}),
      ...(typeof sessionId === "string" ? { sessionId } : {}),
    };
  } catch {
    return {};
  }
};

interface LogoutContext {
  state: { user?: { id: unknown }; session?: { id: string } };
  request: { body?: Row };
  cookies: { get(name: string): string | undefined };
}

/**
 * Ends the sign-in a logout is sent with, and those of the refresh tokens in its cookie and body.
 * Strapi ends one session alone, the refresh token's before the access token's, and among the
 * caller's own: with the cookie of another tab's sign-in the caller stays signed in, and with
 * another account's nobody is signed out, though the cookie is cleared. One of the caller's own is
 * ended by a token that is spent or not Strapi's too, as DELETE /auth/sessions/:id would; another
 * account's by a valid one alone, which is that sign-in's own secret: who holds it could refresh
 * and sign out of it. A logout of all sessions, or of a device, ends what Strapi's would.
 *
 * Before Strapi's own action, which then finds nothing left to end: that one logs a failure, clears
 * the cookie and answers 200, with the session alive.
 */
const endNamed = async (strapi: AccountsStrapi, ctx: LogoutContext): Promise<void> => {
  const { user, session } = ctx.state;
  const body = ctx.request.body ?? {};
  if (!refreshes(strapi) || user === undefined) return;
  const sessions = strapi.sessionManager(ORIGIN);
  const id = String(user.id);
  if (body.scope === "all") return void (await sessions.invalidateRefreshToken(id));
  if (typeof body.deviceId === "string" && body.deviceId !== "")
    return void (await sessions.invalidateRefreshToken(id, body.deviceId));
  const settings = strapi.config.get("plugin::users-permissions.sessions") as
    | { cookie?: { name?: string } }
    | undefined;
  const cookie = ctx.cookies.get(settings?.cookie?.name || "strapi_up_refresh");
  for (const token of [cookie, body.refreshToken]) {
    if (typeof token !== "string") continue;
    const { account, sessionId } = namedBy(token);
    if (account === undefined || sessionId === undefined) continue;
    if (String(account) === id || (await sessions.validateRefreshToken(token)).isValid)
      await sessions.revokeSessionById(String(account), sessionId);
  }
  // Last: were one before it refused, the caller is signed in still and may ask again.
  if (session !== undefined) await sessions.revokeSessionById(id, session.id);
};

/** The controller, each action marked as acting on the credential it checks. */
const guardedAuthController = (strapi: AccountsStrapi, auth: object): object => {
  const guarded = Object.create(auth) as Row;
  // for...in, so an action on the prototype of a controller another file extended is one too.
  for (const name in auth) {
    const action = (auth as Row)[name];
    if (typeof action === "function")
      guarded[name] = function (this: unknown, ...args: unknown[]) {
        return authenticating.run(true, async () => {
          if (name === "logout") await endNamed(strapi, args[0] as LogoutContext);
          return action.apply(this, args) as unknown;
        });
      };
  }
  return guarded;
};

/** The rows of an account's sessions, as they are committed: its own row is held. */
const sessionsOf = (strapi: AccountsStrapi, userId: string, joined: boolean): Promise<Row[]> => {
  const query = strapi.db
    .queryBuilder(SESSION_UID)
    .select(["id", "sessionId", "childId"])
    .where({ userId, origin: ORIGIN });
  // As in holding: in a transaction begun before, MySQL shows a plain read what was there then.
  return orConflict(
    (joined && strapi.db.dialect.client === "mysql" ? query.forUpdate() : query).execute(),
  );
};

/** The sign-in a session is of: it, those refreshed into it and those it was refreshed into. */
const signInOf = (sessions: readonly Row[], sessionId: string): Row[] => {
  const byId = new Map(sessions.map((session) => [session.sessionId, session]));
  const byChild = new Map(sessions.map((session) => [session.childId, session]));
  const chain = new Set<Row>();
  const follow = (from: Row | undefined, next: (session: Row) => Row | undefined): void => {
    for (let at = from; at !== undefined && !chain.has(at); at = next(at)) chain.add(at);
  };
  const session = byId.get(sessionId);
  if (session === undefined) return [];
  follow(session, ({ childId }) => byId.get(childId));
  follow(byChild.get(sessionId), (at) => byChild.get(at.sessionId));
  return [...chain];
};

/**
 * Core's session manager, for this plugin's accounts: a session row is created only while the
 * account's row is held and its stamp is the one the request learned, so a change either finds
 * the row and deletes it, or is seen here first. What ends a session holds the account's row too,
 * so that no refresh under way leaves a child beside it.
 */
const guardSessions = (strapi: AccountsStrapi): void => {
  const methods = Object.getPrototypeOf(strapi.sessionManager(ORIGIN)) as Sessions & {
    origin?: string;
  };
  const { generateRefreshToken, rotateRefreshToken, invalidateRefreshToken, revokeSessionById } =
    methods;
  methods.generateRefreshToken = function (this: { origin?: string }, userId, ...rest) {
    const generate = () => generateRefreshToken.call(this as Sessions, userId, ...rest);
    if (this.origin !== ORIGIN) return generate();
    return holding(strapi, userId, async (user, stamp) => {
      const known = learned(strapi)?.get(String(userId));
      if (user === undefined || (known !== undefined && known !== stamp))
        throw new errors.ValidationError("Invalid identifier or password");
      await touch(strapi, user.id);
      return generate();
    });
  };
  methods.rotateRefreshToken = function (this: { origin?: string }, refreshToken) {
    const rotate = () => rotateRefreshToken.call(this as Sessions, refreshToken);
    // Unverified, it only says whose row to lock first.
    const userId = this.origin === ORIGIN ? namedBy(refreshToken).account : undefined;
    if (userId === undefined) return rotate();
    return holding(strapi, userId, async (user) => {
      if (user !== undefined) await touch(strapi, user.id);
      return rotate();
    });
  };
  methods.invalidateRefreshToken = function (this: { origin?: string }, userId, ...rest) {
    const invalidate = () => invalidateRefreshToken.call(this as Sessions, userId, ...rest);
    if (this.origin !== ORIGIN) return invalidate();
    return holding(strapi, userId, async (user) => {
      if (user !== undefined) await touch(strapi, user.id);
      return invalidate();
    });
  };
  methods.revokeSessionById = function (this: { origin?: string }, userId, sessionId) {
    if (this.origin !== ORIGIN) return revokeSessionById.call(this as Sessions, userId, sessionId);
    const joined = strapi.db.inTransaction();
    return holding(strapi, userId, async (user) => {
      if (user === undefined) return false;
      await touch(strapi, user.id);
      const ended = signInOf(await sessionsOf(strapi, userId, joined), sessionId);
      if (ended.length === 0) return false;
      await strapi.db
        .query(SESSION_UID)
        .deleteMany({ where: { id: { $in: ended.map(({ id }) => id) } } });
      return true;
    });
  };
};

/**
 * Watches every write of a user through the query engine, and learns the stamps of those read.
 * Around the project's hooks: what they change in the data is seen, and one that fails after a
 * write keeps none of this from running.
 */
const watchUsers = (strapi: AccountsStrapi, runHooks: () => void): void => {
  /** The accounts a call that writes a credential finds, by its params, and those it changes. */
  const changing = new WeakMap<object, { found: unknown[]; changed: unknown[] }>();
  /** Those a call may remove. */
  const removing = new WeakMap<object, unknown[]>();

  /** The user service's own write of a change it has renewed. */
  const renewed = (id: unknown): boolean => {
    const change = renewing.getStore();
    if (change?.account !== String(id) || change.written || !strapi.db.inTransaction())
      return false;
    change.written = true;
    return true;
  };
  const beforeUpdate =
    (find: typeof matching) =>
    async ({ params }: UserEvent): Promise<void> => {
      const data = params.data ?? {};
      if (data.password === undefined && data.email === undefined) return;
      let found = await find(strapi, params.where);
      const joined = strapi.db.inTransaction();
      // Found first and locked by id: a filter by a relation is a query that no lock may be in.
      if (joined)
        found = await locked(
          strapi,
          found.map(({ id }) => id),
        );
      const changed = found.filter((user) => changesCredentials(data, user) && !renewed(user.id));
      clearCodes(data, changed);
      for (const { id } of changed)
        await holding(strapi, id, async (user, stamp) => {
          if (user === undefined) return;
          refuseEnded(strapi, id, stamp, data);
          await end(strapi, id);
        });
      changing.set(params, {
        found: found.map(({ id }) => id),
        // In a transaction the write and the new stamp are committed together, the row held until
        // then. Outside one, a sign-in may have learned the new stamp with the row not yet written.
        changed: joined ? [] : changed.map(({ id }) => id),
      });
    };
  const afterUpdate = async ({ params, result }: UserEvent): Promise<void> => {
    const { found, changed } = changing.get(params) ?? { found: [], changed: [] };
    for (const id of changed) await endSessions(strapi, id);
    // Of several accounts its filter finds, a call on one may write another than the one found.
    const written = (result as Row | null)?.id;
    if (changing.has(params) && written !== undefined && !found.includes(written))
      await endSessions(strapi, written);
  };
  const beforeDelete =
    (find: typeof matching) =>
    async ({ params }: UserEvent): Promise<void> => {
      const ids = (await find(strapi, params.where)).map(({ id }) => id);
      const request = strapi.requestContext.get();
      const caller = request === undefined ? undefined : callers.get(request);
      const own = ids.find((id) => String(id) === caller);
      if (own !== undefined)
        await holding(strapi, own, async (user, stamp) => {
          if (user !== undefined) refuseEnded(strapi, own, stamp);
        });
      removing.set(params, ids);
    };
  /** Forgets the stamps of the accounts removed: a filter may have found others that are left. */
  const afterDelete = async ({ params, result }: UserEvent): Promise<void> => {
    const removed = (result as Row | null)?.id;
    const ids = removed === undefined ? (removing.get(params) ?? []) : [removed];
    if (ids.length === 0) return;
    const left = new Set(
      (await matching(strapi, { id: { $in: ids } })).map(({ id }) => String(id)),
    );
    const gone = ids.filter((id) => !left.has(String(id)));
    await strapi.db.query(STAMPS_MODEL.uid).deleteMany({ where: { account: { $in: gone } } });
  };
  strapi.db.lifecycles.subscribe({
    models: [USER_UID],
    afterUpdate,
    afterUpdateMany: afterUpdate,
    afterDelete,
    afterDeleteMany: afterDelete,
    async afterCreate({ result }: UserEvent) {
      await learn(strapi, [result as Row]);
    },
    async afterFindOne({ result }: UserEvent) {
      if (result) await learn(strapi, [result as Row]);
    },
    // A list of users is read for no sign-in, save by the auth controller (a provider's sign-in,
    // a confirmation's code); one found alone may be.
    async afterFindMany({ result }: UserEvent) {
      const rows = (result ?? []) as Row[];
      if (rows.length === 1 || authenticating.getStore() === true) await learn(strapi, rows);
    },
  });
  runHooks();
  strapi.db.lifecycles.subscribe({
    models: [USER_UID],
    beforeUpdate: beforeUpdate(matched),
    beforeUpdateMany: beforeUpdate(matching),
    beforeDelete: beforeDelete(matched),
    beforeDeleteMany: beforeDelete(matching),
  });
};

/**
 * The document service opens its transaction before the accounts are locked in it: the Content
 * Manager's edits and removals of a user join one of camis's instead, so that they wait for a
 * sign-in and go on, where a snapshot from before it could only be refused.
 */
const guardDocuments = (strapi: AccountsStrapi): void => {
  strapi.documents.use(({ uid, action }, next) =>
    uid === USER_UID && ["update", "delete"].includes(action)
      ? inTransaction(strapi, async () => next())
      : next(),
  );
};

/** The Strapi instances whose accounts are guarded already. */
const guarded = new WeakSet<object>();

/**
 * Wraps users-permissions' services and auth controller, and watches the accounts, from a register.
 * `runHooks` registers the project's hooks on them, whether or not the rest is there already.
 */
export const guardAccounts = (
  strapi: AccountsStrapi,
  runHooks: () => void = () => undefined,
): void => {
  if (guarded.has(strapi)) return runHooks();
  guarded.add(strapi);
  strapi.get("models").add(STAMPS_MODEL);
  const services = strapi.get("services");
  services.extend("plugin::users-permissions.user", (user) =>
    guardedUserService(strapi, user as unknown as UserService),
  );
  services.extend("plugin::users-permissions.jwt", (jwt) =>
    guardedJwtService(strapi, jwt as unknown as JwtService),
  );
  strapi
    .get("controllers")
    .extend("plugin::users-permissions.auth", (auth) => guardedAuthController(strapi, auth));
  guardSessions(strapi);
  guardDocuments(strapi);
  watchUsers(strapi, runHooks);
};

/** What a change of address asks of them (./email-change.ts), in a project that has one. */
export { CONFLICTS, holding, inTransaction, refuseEnded };
