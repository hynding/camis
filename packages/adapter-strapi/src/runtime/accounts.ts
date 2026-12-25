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
//
// A request that signs in learns its account's stamp along with the row whose password it checks:
// the stamp is read after the row, and then the row again, so the two belong together if the row
// still has that password and address (a password's stored form never returns to an earlier one,
// its salt being random). The token carries the stamp learned, not the one current when it is
// issued. What writes on the strength of a credential (a session, a new password) first locks the
// user's row, which the change holds locked too, and goes on only if the stamp is still the one
// learned.
//
// The table is a model like Strapi's own core store, not a content type or an attribute of the
// user: a data transfer compares both between projects, and refuses one the other side lacks.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { errors } from "@strapi/utils";

const USER_UID = "plugin::users-permissions.user";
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
  select(columns: string[]): RowQuery;
  where(where: Row): RowQuery;
  forUpdate(): RowQuery;
  execute(): Promise<Row[]>;
}

/** The query engine's event around a call on the user, its state kept from before to after. */
interface UserEvent {
  params: { where?: Row; data?: Row };
  result?: unknown;
  state: { changed?: unknown[]; deleted?: unknown[] };
}

interface Sessions {
  generateRefreshToken(userId: string, deviceId?: string, options?: Row): Promise<unknown>;
  rotateRefreshToken(refreshToken: string): Promise<unknown>;
  validateAccessToken(token: string): { payload: { sessionId?: string } | null };
  invalidateRefreshToken(userId: string, deviceId?: string): Promise<unknown>;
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
}

interface JwtService {
  issue(payload: Row, options?: Row): unknown;
  verify(token: string): Promise<Row | undefined>;
}

/** A stamp no account has: that of a row that changed between its reading and the stamp's. */
const CHANGED = "changed";

/** The stamps each request has learned, by account. */
const learnedBy = new WeakMap<object, Map<string, string | null>>();

/** Set while an action of users-permissions' auth controller runs: it acts on a credential. */
const authenticating = new AsyncLocalStorage<boolean>();

/** The account whose change the user service is making, already renewed: its write is not another. */
const renewing = new AsyncLocalStorage<string>();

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

/** The users a filter finds, with their credentials; locked where the database locks rows. */
const users = (strapi: AccountsStrapi, where: Row, lock = false): Promise<Row[]> => {
  const query = strapi.db.queryBuilder(USER_UID).select(["id", "email", "password"]).where(where);
  // SQLite runs one transaction at a time, and has no such lock.
  return (lock && strapi.db.dialect.client !== "sqlite" ? query.forUpdate() : query).execute();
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

/** Learns the stamps that go with user rows this request has just read, the first time it does. */
const learn = async (strapi: AccountsStrapi, rows: readonly Row[]): Promise<void> => {
  const stamps = learned(strapi);
  if (stamps === undefined) return;
  const fresh = rows.filter((row) => row.id !== undefined && !stamps.has(String(row.id)));
  if (fresh.length === 0) return;
  const ids = fresh.map((row) => row.id);
  const current = await currentStamps(strapi, ids);
  const now = new Map((await users(strapi, { id: { $in: ids } })).map((u) => [String(u.id), u]));
  for (const row of fresh) {
    const id = String(row.id);
    const same = (key: "email" | "password"): boolean =>
      !(key in row) || row[key] === now.get(id)?.[key];
    stamps.set(id, same("email") && same("password") ? (current.get(id) ?? null) : CHANGED);
  }
};

/**
 * Ends every session of an account: a new stamp, so no token issued so far is accepted, and no
 * session row left. In one transaction that holds the user's row, as whatever creates a session
 * does.
 */
export const endSessions = (strapi: AccountsStrapi, userId: unknown): Promise<void> =>
  inTransaction(strapi, async () => {
    const [user] = await users(strapi, { id: userId }, true);
    if (user === undefined) return;
    const stamp = randomBytes(16).toString("base64url");
    const stamps = strapi.db.query(STAMPS_MODEL.uid);
    const { count } = await stamps.updateMany({ where: { account: user.id }, data: { stamp } });
    if (count === 0) await stamps.create({ data: { account: user.id, stamp } });
    if (strapi.sessionManager.hasOrigin(ORIGIN))
      await strapi.sessionManager(ORIGIN).invalidateRefreshToken(String(user.id));
    // The request that made the change goes on with the account as it now is.
    learned(strapi)?.set(String(user.id), stamp);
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

/** The user service, its edit one transaction with what it ends. */
const guardedUserService = <S extends UserService>(strapi: AccountsStrapi, user: S): S => ({
  ...user,
  edit(id: unknown, params: Row = {}) {
    return inTransaction(strapi, async () => {
      const [row] = await users(strapi, { id }, true);
      if (row === undefined) return user.edit.call(this, id, params);
      const known = learned(strapi)?.get(String(row.id));
      // The auth controller's own writes rest on the credential or code it has just checked.
      if (
        authenticating.getStore() === true &&
        known !== undefined &&
        known !== (await currentStamp(strapi, row.id))
      )
        throw refusal(params);
      const data = { ...params };
      if (!changesCredentials(data, row)) return user.edit.call(this, id, data);
      clearCodes(data, [row]);
      await endSessions(strapi, row.id);
      return renewing.run(String(row.id), () => user.edit.call(this, id, data));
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
    if (refreshes(strapi)) {
      const sessions = strapi.sessionManager(ORIGIN);
      const sessionId = sessions.validateAccessToken(token).payload?.sessionId;
      if (sessionId === undefined || !(await sessions.isSessionActive(sessionId)))
        throw new Error("Invalid token.");
      return payload;
    }
    if (payload?.id === undefined || payload.id === null) return payload;
    const stamp = await currentStamp(strapi, payload.id);
    if ((payload.stamp ?? null) !== stamp) throw new Error("Invalid token.");
    const stamps = learned(strapi);
    // Read before the request reads the user, so no later than the row it acts on.
    if (stamps !== undefined && !stamps.has(String(payload.id)))
      stamps.set(String(payload.id), stamp);
    return payload;
  },
});

/** The controller, each action marked as acting on the credential it checks. */
const guardedAuthController = (auth: object): object => {
  const guarded = Object.create(auth) as Row;
  // for...in, so an action on the prototype of a controller another file extended is one too.
  for (const name in auth) {
    const action = (auth as Row)[name];
    if (typeof action === "function")
      guarded[name] = function (this: unknown, ...args: unknown[]) {
        return authenticating.run(true, () => action.apply(this, args) as unknown);
      };
  }
  return guarded;
};

/** The account a refresh token names, unverified: it only says whose row to lock first. */
const accountOf = (refreshToken: string): string | undefined => {
  try {
    const payload = JSON.parse(
      Buffer.from(String(refreshToken).split(".")[1] ?? "", "base64").toString("utf8"),
    ) as { userId?: unknown };
    return payload.userId === undefined ? undefined : String(payload.userId);
  } catch {
    return undefined;
  }
};

/**
 * Core's session manager, for this plugin's accounts: a session row is created only while the
 * account's row is held and its stamp is the one the request learned, so a change either finds
 * the row and deletes it, or is seen here first.
 */
const guardSessions = (strapi: AccountsStrapi): void => {
  const methods = Object.getPrototypeOf(strapi.sessionManager(ORIGIN)) as Sessions & {
    origin?: string;
  };
  const { generateRefreshToken, rotateRefreshToken } = methods;
  methods.generateRefreshToken = function (this: { origin?: string }, userId, ...rest) {
    const generate = () => generateRefreshToken.call(this as Sessions, userId, ...rest);
    if (this.origin !== ORIGIN) return generate();
    return inTransaction(strapi, async () => {
      const [user] = await users(strapi, { id: userId }, true);
      const known = learned(strapi)?.get(String(userId));
      if (
        user === undefined ||
        (known !== undefined && known !== (await currentStamp(strapi, user.id)))
      )
        throw new errors.ValidationError("Invalid identifier or password");
      return generate();
    });
  };
  methods.rotateRefreshToken = function (this: { origin?: string }, refreshToken) {
    const rotate = () => rotateRefreshToken.call(this as Sessions, refreshToken);
    const userId = this.origin === ORIGIN ? accountOf(refreshToken) : undefined;
    if (userId === undefined) return rotate();
    return inTransaction(strapi, async () => {
      await users(strapi, { id: userId }, true);
      return rotate();
    });
  };
};

/** Watches every write of a user through the query engine, and learns the stamps of those read. */
const watchUsers = (strapi: AccountsStrapi): void => {
  const beforeUpdate = async ({ params, state }: UserEvent): Promise<void> => {
    const data = params.data ?? {};
    if (data.password === undefined && data.email === undefined) return;
    const found = await users(strapi, params.where ?? {}, strapi.db.inTransaction());
    const changed = found.filter(
      (user) => changesCredentials(data, user) && renewing.getStore() !== String(user.id),
    );
    clearCodes(data, changed);
    for (const user of changed) await endSessions(strapi, user.id);
    // In a transaction the write and the new stamp are committed together, the row held until then.
    if (!strapi.db.inTransaction()) state.changed = changed.map((user) => user.id);
  };
  // Outside one, a sign-in may have learned the new stamp with the row not yet written.
  const afterUpdate = async ({ state }: UserEvent): Promise<void> => {
    for (const id of state.changed ?? []) await endSessions(strapi, id);
  };
  const beforeDelete = async ({ params, state }: UserEvent): Promise<void> => {
    state.deleted = (await users(strapi, params.where ?? {})).map((user) => user.id);
  };
  const afterDelete = async ({ state }: UserEvent): Promise<void> => {
    await strapi.db
      .query(STAMPS_MODEL.uid)
      .deleteMany({ where: { account: { $in: state.deleted ?? [] } } });
  };
  strapi.db.lifecycles.subscribe({
    models: [USER_UID],
    beforeUpdate,
    afterUpdate,
    beforeUpdateMany: beforeUpdate,
    afterUpdateMany: afterUpdate,
    beforeDelete,
    afterDelete,
    beforeDeleteMany: beforeDelete,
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
  runHooks();
  if (guarded.has(strapi)) return;
  guarded.add(strapi);
  strapi.get("models").add(STAMPS_MODEL);
  const services = strapi.get("services");
  services.extend("plugin::users-permissions.user", (user) =>
    guardedUserService(strapi, user as unknown as UserService),
  );
  services.extend("plugin::users-permissions.jwt", (jwt) =>
    guardedJwtService(strapi, jwt as unknown as JwtService),
  );
  strapi.get("controllers").extend("plugin::users-permissions.auth", guardedAuthController);
  guardSessions(strapi);
  watchUsers(strapi);
};
