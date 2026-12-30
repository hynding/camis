import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database, Model } from "@strapi/database";
import { errors } from "@strapi/utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { endSessions, guardAccounts, STAMPS_MODEL, type AccountsStrapi } from "./accounts";
import { deleteAccount } from "../permissions/runtime/account-deletion";
import { registry, type Registry } from "./__fixtures__/registry";
import { openDatabase, SERVERS } from "./__fixtures__/servers";

// The runtime on Strapi's own query engine (its lifecycles, transactions and row locks), over the
// databases on-delete.test.ts uses. users-permissions and core's session manager are not installed
// here: stand-ins make the same calls in the same order as Strapi 5.67's auth controller, user and
// jwt services and session manager do. scripts/accounts-smoke.ts runs it in a booted Strapi.

const USER = "plugin::users-permissions.user";
const SESSION = "admin::session";
const ROLE = "plugin::users-permissions.role";
const NOTE = "api::note.note";

const models = [
  {
    uid: USER,
    singularName: "user",
    tableName: "up_users",
    attributes: {
      id: { type: "increments" },
      username: { type: "string" },
      email: { type: "string" },
      password: { type: "string" },
      resetPasswordToken: { type: "string" },
      confirmationToken: { type: "string" },
      confirmed: { type: "boolean" },
      role: { type: "relation", relation: "manyToOne", target: ROLE, inversedBy: "users" },
    },
  },
  {
    uid: ROLE,
    singularName: "role",
    tableName: "up_roles",
    attributes: {
      id: { type: "increments" },
      name: { type: "string" },
      users: { type: "relation", relation: "oneToMany", target: USER, mappedBy: "role" },
    },
  },
  {
    uid: NOTE,
    singularName: "note",
    tableName: "notes",
    attributes: {
      id: { type: "increments" },
      documentId: { type: "string" },
      title: { type: "string" },
      owner: { type: "relation", relation: "manyToOne", target: USER },
    },
  },
  {
    uid: SESSION,
    singularName: "session",
    tableName: "strapi_sessions",
    attributes: {
      id: { type: "increments" },
      userId: { type: "string" },
      sessionId: { type: "string" },
      childId: { type: "string" },
      deviceId: { type: "string" },
      origin: { type: "string" },
      status: { type: "string" },
    },
  },
  STAMPS_MODEL,
] as unknown as Model[];

type Row = Record<string, unknown>;

interface Session {
  jwt: string;
  refreshToken?: string;
}
interface UserService {
  ensureHashedPasswords(values: Row): Promise<Row>;
  edit(id: unknown, params?: Row): Promise<unknown>;
  remove(params: Row): Promise<unknown>;
  validatePassword(password: unknown, stored: unknown): Promise<boolean>;
}
interface JwtService {
  issue(payload: Row): unknown;
  verify(token: string): Promise<Row>;
}
interface AuthController {
  answer(id: unknown): Promise<Session>;
  callback(body: Row): Promise<Session>;
  changePassword(body: Row): Promise<Session>;
  forgotPassword(body: Row): Promise<void>;
  resetPassword(body: Row): Promise<Session>;
  emailConfirmation(query: Row): Promise<Session>;
  logout(ctx: LogoutContext): Promise<unknown>;
}
interface LogoutContext {
  state: { user: { id: number }; session: { id: string } };
  request: { body: Row };
  cookies: { get(name: string): string | undefined; set(name: string, value: string): void };
}

let db: Database;
let mode: "legacy-support" | "refresh" = "legacy-support";
/** The refresh cookie's name, where the project gives it one. */
let cookieName: string | undefined;

// A salted form of the password, not a hash: nothing here needs one, only that each is new.
const salted = (password: unknown): string =>
  `${randomBytes(4).toString("hex")}:${String(password)}`;

// A token is its payload: signing is not what is tested.
const encode = (payload: Row): string =>
  `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.x`;
const decode = (token: string): Row =>
  JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Row;

/** Where a test holds a request, by name: it waits there until released. */
const holds = new Map<string, { reached: () => void; release: Promise<void> }>();
const pause = async (name: string): Promise<void> => {
  const hold = holds.get(name);
  if (hold === undefined) return;
  holds.delete(name);
  hold.reached();
  await hold.release;
};
const holdAt = (name: string) => {
  let reached!: () => void;
  let release!: () => void;
  const hold = { reached: new Promise<void>((d) => (reached = d)), release: () => release() };
  holds.set(name, { reached, release: new Promise<void>((d) => (release = d)) });
  return hold;
};

// Core's session manager: its methods on the prototype of what sessionManager(origin) returns.
class OriginSessionManager {
  constructor(readonly origin: string) {}
  async generateRefreshToken(userId: string, deviceId?: string) {
    const sessionId = randomBytes(8).toString("hex");
    const data = { userId, sessionId, deviceId, origin: this.origin, childId: null };
    await db.query(SESSION).create({ data: { ...data, status: "active" } });
    await pause("session created");
    return { token: encode({ userId, sessionId, type: "refresh" }), sessionId };
  }
  async generateAccessToken(refreshToken: string) {
    const { sessionId, userId } = decode(refreshToken);
    const session = await db.query(SESSION).findOne({ where: { sessionId } });
    if (!session || session.status !== "active") return { error: "invalid_refresh_token" };
    return { token: encode({ userId, sessionId, type: "access" }) };
  }
  async rotateRefreshToken(refreshToken: string) {
    const { sessionId, userId } = decode(refreshToken);
    const current = await db.query(SESSION).findOne({ where: { sessionId } });
    if (!current || current.status !== "active") return { error: "invalid_refresh_token" };
    await pause("parent read");
    const childId = randomBytes(8).toString("hex");
    const { deviceId } = current;
    const data = { userId, sessionId: childId, deviceId, origin: this.origin, childId: null };
    await db.query(SESSION).create({ data: { ...data, status: "active" } });
    await db.query(SESSION).update({ where: { sessionId }, data: { status: "rotated", childId } });
    return { token: encode({ userId, sessionId: childId, type: "refresh" }) };
  }
  validateAccessToken(token: string) {
    const payload = decode(token);
    return payload.type === "access"
      ? { isValid: true, payload }
      : { isValid: false, payload: null };
  }
  async validateRefreshToken(
    refreshToken: string,
  ): Promise<{ isValid: boolean; userId?: unknown; sessionId?: unknown }> {
    if (!refreshToken.startsWith("x.")) return { isValid: false };
    const { sessionId, userId, type } = decode(refreshToken);
    if (type !== "refresh") return { isValid: false };
    const session = await db.query(SESSION).findOne({ where: { sessionId } });
    return refreshToken.endsWith(".x") && session?.status === "active" && session.userId === userId
      ? { isValid: true, userId, sessionId }
      : { isValid: false };
  }
  async invalidateRefreshToken(userId: string, deviceId?: string) {
    const device = deviceId === undefined ? {} : { deviceId };
    await db.query(SESSION).deleteMany({ where: { userId, origin: this.origin, ...device } });
  }
  async revokeSessionById(userId: string, sessionId: string) {
    const session = await db.query(SESSION).findOne({ where: { sessionId } });
    if (session?.userId !== userId || session?.origin !== this.origin) return false;
    await db.query(SESSION).deleteMany({ where: { sessionId } });
    return true;
  }
  async isSessionActive(sessionId: string) {
    const session = await db.query(SESSION).findOne({ where: { sessionId } });
    return session !== null && session.origin === this.origin;
  }
}

const requests = new AsyncLocalStorage<Row>();
/** What a project's hook does once an account is written, when a test has one. */
let afterWrite: (() => unknown) | undefined;
const registered: { uid: string }[] = [];
const warnings: string[] = [];

const plugin = {
  services: {
    user: (): UserService => ({
      async ensureHashedPasswords(values) {
        if (values.password !== undefined) values.password = salted(values.password);
        return values;
      },
      async edit(id, params = {}) {
        // Through the document service, which finds the entry and hashes the password itself.
        const user = await db.query(USER).findOne({ where: { id }, select: ["id"] });
        if (!user) return null;
        return documentCall(USER, "update", async () =>
          db.query(USER).update({ where: { id }, data: await this.ensureHashedPasswords(params) }),
        );
      },
      async remove(params) {
        await strapi.sessionManager("users-permissions").invalidateRefreshToken(String(params.id));
        return db.query(USER).delete({ where: params });
      },
      validatePassword: async (password, stored) =>
        String(stored).slice(String(stored).indexOf(":") + 1) === password,
    }),
    jwt: (): JwtService => ({
      issue: (payload) => encode({ ...payload, iat: 1 }),
      async verify(token) {
        if (mode === "refresh") {
          const result = new OriginSessionManager("users-permissions").validateAccessToken(token);
          if (!result.isValid) throw new Error("Invalid token.");
          return { id: Number(result.payload!.userId) };
        }
        return decode(token);
      },
    }),
  },
  controllers: {
    auth: (): AuthController => ({
      async answer(id) {
        if (mode === "legacy-support") return { jwt: services.jwt.issue({ id }) as string };
        const sessions = strapi.sessionManager("users-permissions");
        const refresh = await sessions.generateRefreshToken(String(id));
        const access = await sessions.generateAccessToken(refresh.token);
        if (access.error !== undefined) throw new errors.ApplicationError("Invalid credentials");
        return { jwt: access.token!, refreshToken: refresh.token };
      },
      async callback({ identifier, password }) {
        await pause("before the user is read");
        const user = await db.query(USER).findOne({ where: { email: identifier } });
        if (!user || !(await services.user.validatePassword(password, user.password)))
          throw new errors.ValidationError("Invalid identifier or password");
        await pause("password checked");
        return this.answer(user.id);
      },
      async changePassword({ id, currentPassword, password }) {
        const user = await db.query(USER).findOne({ where: { id } });
        if (!(await services.user.validatePassword(currentPassword, user!.password)))
          throw new errors.ValidationError("The provided current password is invalid");
        await pause("current password checked");
        await services.user.edit(user!.id, { password });
        return this.answer(user!.id);
      },
      async forgotPassword({ email, code }) {
        const user = await db.query(USER).findOne({ where: { email } });
        await pause("recovery read the user");
        await services.user.edit(user!.id, { resetPasswordToken: code });
      },
      async resetPassword({ code, password }) {
        const user = await db.query(USER).findOne({ where: { resetPasswordToken: code } });
        if (!user) throw new errors.ValidationError("Incorrect code provided");
        await pause("code checked");
        await services.user.edit(user.id, { resetPasswordToken: null, password });
        return this.answer(user.id);
      },
      async emailConfirmation({ confirmation }) {
        const [user] = await db
          .query(USER)
          // The first created, so that a test of a code many accounts have knows which is read.
          .findMany({ where: { confirmationToken: confirmation }, orderBy: { id: "asc" } });
        if (!user) throw new errors.ValidationError("Invalid token");
        await pause("confirmation read");
        await services.user.edit(user.id, { confirmed: true, confirmationToken: null });
        return this.answer(user.id);
      },
      // As Strapi 5.67 chooses the session: the refresh token's before the access token's.
      async logout({ state, request: { body }, cookies }) {
        const sessions = strapi.sessionManager("users-permissions");
        const id = String(state.user.id);
        const revoke = async (): Promise<unknown> => {
          if (body.scope === "all") return sessions.invalidateRefreshToken(id);
          if (body.deviceId) return sessions.invalidateRefreshToken(id, String(body.deviceId));
          const token = cookies.get(cookieName ?? "strapi_up_refresh") ?? body.refreshToken;
          const named = token ? await sessions.validateRefreshToken(String(token)) : undefined;
          const sessionId = named?.isValid ? String(named.sessionId) : state.session.id;
          return sessions.revokeSessionById(id, sessionId);
        };
        // It logs a failure, and clears the cookie and answers 200 all the same.
        await revoke().catch(() => undefined);
        cookies.set(cookieName ?? "strapi_up_refresh", "");
      },
    }),
  },
};

/** A document service middleware: around a call, given what it is and what goes on with it. */
type DocumentMiddleware = (call: Row, next: () => Promise<unknown>) => Promise<unknown>;
let middlewares: DocumentMiddleware[] = [];

/** A call of the document service: its middlewares, around the transaction or savepoint it writes in. */
const documentCall = (uid: string, action: string, write: () => Promise<unknown>) =>
  middlewares.reduceRight<() => Promise<unknown>>(
    (next, middleware) => async () => middleware({ uid, action }, next),
    async () => (db.inTransaction() ? db.savepoint(write) : db.transaction(write)),
  )();

let registries: { services: Registry; controllers: Registry };

const strapi = {
  db: {
    query: (uid: string) => db.query(uid),
    queryBuilder: (uid: string) => db.queryBuilder(uid),
    transaction: <T>(work: never): Promise<T> => db.transaction(work) as Promise<T>,
    inTransaction: () => db.inTransaction(),
    get lifecycles() {
      return db.lifecycles;
    },
    get dialect() {
      return db.dialect;
    },
  },
  get: (name: "models" | "services" | "controllers") =>
    name === "models"
      ? { add: (model: { uid: string }) => registered.push(model) }
      : registries[name],
  documents: { use: (middleware: DocumentMiddleware) => middlewares.push(middleware) },
  config: {
    get: (key: string) =>
      key === "plugin::users-permissions.sessions" ? { cookie: { name: cookieName } } : mode,
  },
  requestContext: { get: () => requests.getStore() },
  sessionManager: Object.assign((origin: string) => new OriginSessionManager(origin), {
    hasOrigin: (origin: string) => origin === "users-permissions",
  }),
  log: { warn: (message: string) => warnings.push(message) },
};

/** The stand-in, as the runtime is given Strapi. */
const STRAPI = strapi as unknown as AccountsStrapi;
let given: AccountsStrapi;

let services: { user: UserService; jwt: JwtService };
let auth: AuthController;

/** Runs work as a request of its own, as Strapi's request context does. */
const request = <T>(work: () => Promise<T>): Promise<T> => requests.run({}, work);

const settled = async (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    (value) => ({ done: value }),
    (error: unknown) => ({ failed: error }),
  );

const after = <T>(work: Promise<T>, ms = 400): Promise<T | "waiting"> =>
  Promise.race([work, new Promise<"waiting">((d) => setTimeout(() => d("waiting"), ms))]);

const newUser = async (name = "ada", more: Row = {}): Promise<{ id: number; email: string }> =>
  (await db.query(USER).create({
    data: {
      ...more,
      username: name,
      email: `${name}@example.test`,
      password: salted("old password"),
      confirmed: true,
    },
  })) as never;

const signIn = (user: { email: string }, password = "old password"): Promise<Session> =>
  request(() => auth.callback({ identifier: user.email, password }));

const newNote = ({ id }: { id: number }): Promise<{ id: number }> =>
  db.query(NOTE).create({ data: { documentId: "note", title: "a", owner: id } }) as never;

/** The rows an account owns, and Strapi as account deletion is given it. */
const OWNED = { [NOTE]: ["owner"] };
const deleting = {
  ...strapi,
  db: strapi.db,
  documents: (uid: string) => ({
    delete: async ({ documentId }: { documentId: string }) => {
      await pause("owned rows found");
      await db.query(uid).deleteMany({ where: { documentId } });
    },
  }),
  plugin: () => ({ service: () => services.user }),
} as unknown as Parameters<typeof deleteAccount>[0];

/** Whether a request with the token is let in, as the strategy's getToken and verify decide. */
const accepted = (token: string): Promise<boolean> =>
  request(() =>
    services.jwt.verify(token).then(
      () => true,
      () => false,
    ),
  );

/** Runs work as a request the token was let in with, as the strategy reads its account. */
const signedIn = <T>(token: string, work: () => Promise<T>): Promise<T> =>
  request(async () => {
    const { id } = await services.jwt.verify(token);
    await pause("token verified");
    await db.query(USER).findOne({ where: { id } });
    await pause("let in");
    return work();
  });

/** What a request to one's own account may write, beside a change of password. */
const ownWrites: [string, (id: number) => Promise<unknown>][] = [
  [
    "an edit",
    (id) => services.user.edit(id, { email: "intruder@example.test", password: "intruder's" }),
  ],
  ["an edit of no credential", (id) => services.user.edit(id, { username: "intruder" })],
  ["a removal", (id) => services.user.remove({ id })],
  [
    "a project's own write",
    (id) =>
      db.query(USER).update({ where: { id }, data: { password: salted("intruder's") } }) as never,
  ],
  [
    "a project's own delete",
    (id) => db.transaction(() => db.query(USER).delete({ where: { id } })) as Promise<unknown>,
  ],
];

const changes: [string, (user: { id: number; email: string }) => Promise<unknown>][] = [
  [
    "the owner changes the password",
    (user) =>
      request(() =>
        auth.changePassword({
          id: user.id,
          currentPassword: "old password",
          password: "new password",
        }),
      ),
  ],
  [
    "a code resets the password",
    async (user) => {
      await request(() => auth.forgotPassword({ email: user.email, code: "a-code" }));
      return request(() => auth.resetPassword({ code: "a-code", password: "new password" }));
    },
  ],
  [
    "an administrator sets the password through the user service",
    (user) => request(() => services.user.edit(user.id, { password: "new password" })),
  ],
  [
    "a transaction writes the password, as the Content Manager's document service does",
    (user) =>
      db.transaction(() =>
        db.query(USER).update({ where: { id: user.id }, data: { password: salted("new") } }),
      ) as Promise<unknown>,
  ],
  [
    "code writes the password through the query engine",
    (user) => db.query(USER).update({ where: { id: user.id }, data: { password: salted("new") } }),
  ],
  [
    "code writes the password of many users at once",
    (user) =>
      db.query(USER).updateMany({ where: { email: user.email }, data: { password: salted("n") } }),
  ],
  [
    "the address changes",
    (user) => request(() => services.user.edit(user.id, { email: "other@example.test" })),
  ],
  ["code ends the sessions", (user) => endSessions(STRAPI, user.id)],
];

describe.each(SERVERS.filter((server) => server.url !== undefined))("on $name", (server) => {
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "camis-accounts-"));
    (globalThis as { strapi?: unknown }).strapi = strapi;
    db = await openDatabase(server, directory, models);
    registries = {
      services: registry(
        {
          "plugin::users-permissions.user": plugin.services.user,
          "plugin::users-permissions.jwt": plugin.services.jwt,
        },
        () => strapi,
      ),
      controllers: registry(
        { "plugin::users-permissions.auth": plugin.controllers.auth },
        () => strapi,
      ),
    };
    registered.length = 0;
    middlewares = [];
    // A Strapi of its own for each server: one is guarded once, however often it is asked for.
    given = { ...strapi, db: strapi.db } as unknown as AccountsStrapi;
    db.lifecycles.subscribe({ models: [USER], afterFindOne: () => pause("user row read") });
    // As a project's hook on its accounts is registered.
    guardAccounts(given, () =>
      db.lifecycles.subscribe({
        models: [USER],
        afterUpdate: async () => void (await afterWrite?.()),
      }),
    );
    guardAccounts(given);
    db.lifecycles.subscribe({ models: [USER], beforeUpdate: () => pause("row not yet written") });
    services = {
      user: registries.services.get("plugin::users-permissions.user") as unknown as UserService,
      jwt: registries.services.get("plugin::users-permissions.jwt") as unknown as JwtService,
    };
    auth = registries.controllers.get(
      "plugin::users-permissions.auth",
    ) as unknown as AuthController;
  });

  afterAll(async () => {
    await db.destroy();
    delete (globalThis as { strapi?: unknown }).strapi;
    rmSync(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    holds.clear();
    afterWrite = undefined;
    cookieName = undefined;
    warnings.length = 0;
    for (const m of models) await db.query(m.uid).deleteMany({});
  });

  it("registers the stamps' table with Strapi, once however often it is called", () => {
    expect(registered).toEqual([STAMPS_MODEL]);
  });

  describe.each(["legacy-support", "refresh"] as const)("with jwtManagement %s", (management) => {
    beforeEach(() => {
      mode = management;
    });

    it("takes a token until the account's credentials change", async () => {
      const { jwt } = await signIn(await newUser());
      expect(await accepted(jwt)).toBe(true);
    });

    it.each(changes)("ends every session when %s", async (_, change) => {
      const user = await newUser();
      const other = await newUser("grace");
      const sessions = [await signIn(user), await signIn(user)];
      const kept = await signIn(other);

      await change(user);

      for (const { jwt } of sessions) expect(await accepted(jwt)).toBe(false);
      expect(await accepted(kept.jwt)).toBe(true);
    });

    it("ends them each time, and takes the tokens issued since", async () => {
      const user = await newUser();
      const first = await request(() =>
        auth.changePassword({ id: user.id, currentPassword: "old password", password: "second" }),
      );
      expect(await accepted(first.jwt)).toBe(true);
      const signedIn = await signIn(user, "second");
      expect(await accepted(signedIn.jwt)).toBe(true);
      const second = await request(() =>
        auth.changePassword({ id: user.id, currentPassword: "second", password: "third" }),
      );
      expect(await accepted(first.jwt)).toBe(false);
      expect(await accepted(signedIn.jwt)).toBe(false);
      expect(await accepted(second.jwt)).toBe(true);
    });

    it("keeps the sessions on a write that changes neither", async () => {
      const user = await newUser();
      const { jwt } = await signIn(user);
      await request(() => services.user.edit(user.id, { username: "countess" }));
      await request(() => services.user.edit(user.id, { email: "ADA@example.test" }));
      expect(await accepted(jwt)).toBe(true);
    });

    it("gives a sign-in that checked the old password no token that outlives the change", async () => {
      const user = await newUser();
      const hold = holdAt("password checked");
      const signingIn = settled(signIn(user));
      await hold.reached;
      await changes[0]![1](user);
      hold.release();
      const outcome = (await signingIn) as { done?: { jwt: string }; failed?: Error };
      if (outcome.done === undefined)
        expect(outcome.failed!.message).toBe("Invalid identifier or password");
      else expect(await accepted(outcome.done.jwt)).toBe(false);
      expect(await signIn(user, "new password").then(({ jwt }) => accepted(jwt))).toBe(true);
    });

    it("gives none to a sign-in that read the row before the change and the stamp after", async () => {
      const user = await newUser();
      const hold = holdAt("user row read");
      const signingIn = settled(signIn(user));
      await hold.reached;
      await changes[2]![1](user);
      hold.release();
      const outcome = (await signingIn) as { done?: { jwt: string } };
      if (outcome.done !== undefined) expect(await accepted(outcome.done.jwt)).toBe(false);
      expect(await db.query(SESSION).count({})).toBe(0);
    });

    it("gives none to a sign-in that ran while code outside a transaction wrote the row", async () => {
      const user = await newUser();
      const hold = holdAt("row not yet written");
      const change = changes[4]![1](user);
      await hold.reached;
      const { jwt } = await signIn(user);
      hold.release();
      await change;
      expect(await accepted(jwt)).toBe(false);
      expect(await db.query(SESSION).count({})).toBe(0);
    });

    it("refuses a second change that proved the password the first one replaced", async () => {
      const user = await newUser();
      const hold = holdAt("current password checked");
      const late = settled(
        request(() =>
          auth.changePassword({
            id: user.id,
            currentPassword: "old password",
            password: "the intruder's",
          }),
        ),
      );
      await hold.reached;
      await changes[2]![1](user);
      hold.release();
      expect(await late).toMatchObject({
        failed: { message: "The provided current password is invalid" },
      });
      expect(await accepted((await signIn(user, "new password")).jwt)).toBe(true);
    });

    // The change commits either once the request is let in, or between its token's check and the
    // read of its account, whose row and stamp are then those of the change.
    it.each(
      ownWrites.flatMap(([what, write]) =>
        ["let in", "token verified"].map((when) => [what, when, write] as const),
      ),
    )(
      "refuses %s of its own account by a request whose session has ended since it was %s",
      async (_, when, write) => {
        const user = await newUser();
        const { jwt } = await signIn(user);
        const hold = holdAt(when);
        const late = settled(signedIn(jwt, () => write(user.id)));
        await hold.reached;
        await changes[0]![1](user);
        hold.release();
        expect(await late).toMatchObject({ failed: { name: "UnauthorizedError" } });
        expect(await db.query(USER).findOne({ where: { id: user.id } })).toMatchObject({
          username: "ada",
          email: "ada@example.test",
        });
        expect(await accepted((await signIn(user, "new password")).jwt)).toBe(true);
      },
    );

    it("takes them while the session lasts, a second one after the first ended it too", async () => {
      const user = await newUser();
      const { jwt } = await signIn(user);
      await signedIn(jwt, async () => {
        await services.user.edit(user.id, { password: "second" });
        await services.user.edit(user.id, { password: "third" });
      });
      const { jwt: later } = await signIn(user, "third");
      await signedIn(later, () => services.user.remove({ id: user.id }));
      expect(await db.query(USER).count({})).toBe(0);
    });

    it("leaves an administrator's edit alone, the account's own sessions ended meanwhile", async () => {
      const user = await newUser();
      const { jwt } = await signIn(await newUser("grace"));
      const hold = holdAt("other account read");
      const edit = signedIn(jwt, async () => {
        await db.query(USER).findOne({ where: { id: user.id } });
        await pause("other account read");
        return services.user.edit(user.id, { password: "given" });
      });
      await hold.reached;
      await endSessions(STRAPI, user.id);
      hold.release();
      await edit;
      expect(await accepted((await signIn(user, "given")).jwt)).toBe(true);
    });

    it("refuses a confirmation whose code went to several accounts, once one of them changed", async () => {
      const users = [await newUser(), await newUser("grace")];
      for (const { id } of users) await services.user.edit(id, { confirmationToken: "a-code" });
      const hold = holdAt("confirmation read");
      const late = settled(request(() => auth.emailConfirmation({ confirmation: "a-code" })));
      await hold.reached;
      await changes[2]![1](users[0]!);
      hold.release();
      expect(await late).toMatchObject({ failed: { message: "Invalid token" } });
    });

    it.each([
      ["one account", (where: Row, data: Row) => db.query(USER).update({ where, data })],
      ["many", (where: Row, data: Row) => db.query(USER).updateMany({ where, data })],
    ])("takes back the codes mailed when code of its own writes %s", async (_, write) => {
      const codes = { resetPasswordToken: "reset", confirmationToken: "confirm" };
      const user = await newUser();
      await db.query(USER).update({ where: { id: user.id }, data: { ...codes } });
      await write({ id: user.id }, { password: salted("new") });
      const read = () => db.query(USER).findOne({ where: { id: user.id } });
      expect(await read()).toMatchObject({ ...codes, resetPasswordToken: null });
      await db.query(USER).update({ where: { id: user.id }, data: { ...codes } });
      await write({ id: user.id }, { email: "other@example.test" });
      expect(await read()).toMatchObject({ resetPasswordToken: null, confirmationToken: null });
    });

    it("ends them when code in a transaction finds the account by a relation", async () => {
      const role = (await db.query(ROLE).create({ data: { name: "member" } })) as { id: number };
      const user = await newUser("ada", { role: role.id });
      const { jwt } = await signIn(user);
      await db.transaction(() =>
        db.query(USER).update({
          where: { role: { id: role.id } },
          data: { password: salted("new password") },
        }),
      );
      expect(await accepted(jwt)).toBe(false);
      expect(await accepted((await signIn(user, "new password")).jwt)).toBe(true);
    });

    it("ends those of the account changed alone, where others match the write's filter", async () => {
      const users = [await newUser(), await newUser("grace")];
      const tokens = [(await signIn(users[0]!)).jwt, (await signIn(users[1]!)).jwt];
      const written = (await db.query(USER).update({
        where: { confirmed: true },
        data: { password: salted("new password") },
      })) as { id: number };
      for (const [i, token] of tokens.entries())
        expect(await accepted(token)).toBe(users[i]!.id !== written.id);
    });

    // The document service writes in a savepoint of the change's transaction, and Strapi goes on
    // giving what a hook leaves behind that savepoint: a change made there later is an error, not a
    // change whose sessions live on. Made by a request of its own, it ends them as any does.
    it("ends them for a change that work a change's hook began makes later", async () => {
      const user = await newUser();
      let release!: () => void;
      const later = new Promise<void>((done) => (release = done));
      const change = () =>
        db.query(USER).update({ where: { id: user.id }, data: { email: "later@example.test" } });
      let work: Promise<unknown> | undefined;
      afterWrite = () => {
        afterWrite = undefined;
        work = settled(later.then(change));
      };
      await request(() => services.user.edit(user.id, { password: "new password" }));
      const { jwt } = await signIn(user, "new password");
      release();
      const { failed } = (await work) as { failed?: Error };
      expect(failed?.message).toMatch(/Transaction query already complete/);
      expect(await db.query(USER).findOne({ where: { id: user.id } })).toMatchObject({
        email: user.email,
      });
      expect(await accepted(jwt)).toBe(true);
      await request(change);
      expect(await accepted(jwt)).toBe(false);
    });

    it("gives no token to a sign-in during a write outside a transaction whose hook then fails", async () => {
      const user = await newUser();
      const hold = holdAt("row not yet written");
      const change = settled(changes[4]![1](user));
      await hold.reached;
      const { jwt } = await signIn(user);
      afterWrite = () => Promise.reject(new Error("refused by the hook"));
      hold.release();
      expect(await change).toMatchObject({ failed: { message: "refused by the hook" } });
      expect(await accepted(jwt)).toBe(false);
      expect(await db.query(SESSION).count({})).toBe(0);
    });

    it("takes a reset code once, however many requests carry it at the same time", async () => {
      const user = await newUser();
      await request(() => auth.forgotPassword({ email: user.email, code: "a-code" }));
      const hold = holdAt("code checked");
      const late = settled(
        request(() => auth.resetPassword({ code: "a-code", password: "second use" })),
      );
      await hold.reached;
      await request(() => auth.resetPassword({ code: "a-code", password: "first use" }));
      hold.release();
      expect(await late).toMatchObject({ failed: { message: "Incorrect code provided" } });
    });

    it("leaves no reset code for the address an account had", async () => {
      const user = await newUser();
      await request(() => auth.forgotPassword({ email: user.email, code: "sent-to-the-old" }));
      const hold = holdAt("recovery read the user");
      const late = settled(
        request(() => auth.forgotPassword({ email: user.email, code: "sent-late" })),
      );
      await hold.reached;
      await request(() => services.user.edit(user.id, { email: "other@example.test" }));
      hold.release();
      await late;
      expect(await db.query(USER).findOne({ where: { id: user.id } })).toMatchObject({
        email: "other@example.test",
        resetPasswordToken: null,
      });
    });

    it("confirms an address with the mail's code, and signs in from it", async () => {
      const user = await newUser();
      await services.user.edit(user.id, { confirmationToken: "a-code" });
      const { jwt } = await request(() => auth.emailConfirmation({ confirmation: "a-code" }));
      expect(await accepted(jwt)).toBe(true);
    });

    it("signs in again after code ended the sessions", async () => {
      const user = await newUser();
      await endSessions(STRAPI, user.id);
      expect(await accepted((await signIn(user)).jwt)).toBe(true);
    });

    it("forgets a deleted account's stamp", async () => {
      const user = await newUser();
      await endSessions(STRAPI, user.id);
      expect(await db.query(STAMPS_MODEL.uid).count({})).toBe(1);
      await db.query(USER).delete({ where: { id: user.id } });
      expect(await db.query(STAMPS_MODEL.uid).count({})).toBe(0);
    });

    it.each([
      [
        "a delete that finds more accounts than the one it removes",
        () => db.query(USER).delete({ where: { confirmed: true } }),
        1,
      ],
      [
        "a delete of many by a filter beside its where",
        () => db.query(USER).deleteMany({ filters: { username: "grace" } } as never),
        1,
      ],
    ])("forgets no stamp of an account that is left by %s", async (_, remove, left) => {
      const users = [await newUser(), await newUser("grace")];
      const tokens = [(await signIn(users[0]!)).jwt, (await signIn(users[1]!)).jwt];
      for (const { id } of users) await endSessions(STRAPI, id);
      await remove();
      expect(await db.query(USER).count({})).toBe(left);
      // The token of an account that is gone names no one, whatever it carries.
      for (const [i, token] of tokens.entries())
        if ((await db.query(USER).count({ where: { id: users[i]!.id } })) > 0)
          expect(await accepted(token)).toBe(false);
      expect(await db.query(STAMPS_MODEL.uid).count({})).toBe(left);
    });
  });

  describe("with refresh tokens", () => {
    beforeEach(() => {
      mode = "refresh";
    });

    it("refuses the refresh tokens of the sessions ended, and their access tokens", async () => {
      const user = await newUser();
      const { refreshToken, jwt } = await signIn(user);
      await endSessions(STRAPI, user.id);
      expect(
        await strapi.sessionManager("users-permissions").rotateRefreshToken(refreshToken!),
      ).toEqual({ error: "invalid_refresh_token" });
      expect(await accepted(jwt)).toBe(false);
      expect(await db.query(SESSION).count({})).toBe(0);
    });

    it.each(["abc", 99999999999, 1e30, -1, 1.5, null, { id: 1 }])(
      "answers a forged refresh token of the account %j as any other",
      async (userId) => {
        const forged = encode({ userId, sessionId: "none", type: "refresh" });
        expect(await strapi.sessionManager("users-permissions").rotateRefreshToken(forged)).toEqual(
          { error: "invalid_refresh_token" },
        );
      },
    );

    const sessions = () => strapi.sessionManager("users-permissions");
    /** The session a token is of. */
    const of = (token: string) => decode(token).sessionId as string;
    /** A sign-in refreshed twice: the tokens it was given, oldest first. */
    const refreshed = async (user: { email: string }): Promise<Required<Session>[]> => {
      const tokens = [(await signIn(user)) as Required<Session>];
      while (tokens.length < 3) {
        const { token } = await sessions().rotateRefreshToken(tokens.at(-1)!.refreshToken);
        const access = await sessions().generateAccessToken(token!);
        tokens.push({ jwt: access.token!, refreshToken: token! });
      }
      return tokens;
    };

    // A session revoked is the listed one, or, from before the last refresh, one it has left
    // behind; a logout revokes the one of the access token it is sent with.
    it.each([
      ["its first", 0],
      ["a middle", 1],
      ["its current", 2],
    ])("ends the whole sign-in by the session of %s token, and no other", async (_, at) => {
      const user = await newUser();
      const other = await refreshed(user);
      const tokens = await refreshed(user);
      const { id } = user;
      expect(await sessions().revokeSessionById(String(id), of(tokens[at]!.jwt))).toBe(true);
      for (const { jwt, refreshToken } of tokens) {
        expect(await accepted(jwt)).toBe(false);
        expect(await sessions().rotateRefreshToken(refreshToken)).toMatchObject({
          error: "invalid_refresh_token",
        });
      }
      for (const { jwt } of other) expect(await accepted(jwt)).toBe(true);
      expect(await sessions().rotateRefreshToken(other.at(-1)!.refreshToken)).toHaveProperty(
        "token",
      );
    });

    /** A logout by the access token, with a refresh token in the cookie or the body. */
    const cleared: string[] = [];
    const logout = (jwt: string, cookie?: string, body: Row = {}) =>
      request(() =>
        auth.logout({
          state: { user: { id: Number(decode(jwt).userId) }, session: { id: of(jwt) } },
          request: { body },
          cookies: {
            get: (name) => (name === (cookieName ?? "strapi_up_refresh") ? cookie : undefined),
            set: (name) => void cleared.push(name),
          },
        }),
      );
    const live = (...tokens: Session[]) => Promise.all(tokens.map(({ jwt }) => accepted(jwt)));

    it.each(["cookie", "body"])(
      "signs out of the access token's sign-in and of the one the %s names, and no other",
      async (where) => {
        const user = await newUser();
        const grace = await newUser("grace");
        const send = (jwt: string, token: string) =>
          where === "cookie" ? logout(jwt, token) : logout(jwt, undefined, { refreshToken: token });
        const [first, second, third] = [
          await signIn(user),
          await refreshed(user),
          await refreshed(user),
        ];
        await send(third[0]!.jwt, second[2]!.refreshToken);
        expect(await live(first, ...second, ...third)).toEqual([true, ...Array(6).fill(false)]);
        // Another account's: whoever holds its refresh token could sign it out as well.
        const [hers, herOther] = [await refreshed(grace), await signIn(grace)];
        await send(first.jwt, hers[2]!.refreshToken);
        expect(await live(first, ...hers, herOther)).toEqual([false, false, false, false, true]);
      },
    );

    it("signs out of a sign-in of the account's by a refresh token spent already", async () => {
      const user = await newUser();
      const [by, spent] = [await signIn(user), await refreshed(user)];
      await logout(by.jwt, spent[0]!.refreshToken);
      expect(await live(by, ...spent)).toEqual([false, false, false, false]);
    });

    it("ends no other account's sign-in by a token that is forged, spent or none", async () => {
      const grace = await refreshed(await newUser("grace"));
      const user = await newUser();
      const forged = grace[2]!.refreshToken.replace(/x$/, "forged");
      for (const token of [forged, grace[0]!.refreshToken, grace[2]!.jwt, "", "abc", encode({})]) {
        const by = await signIn(user);
        const other = await signIn(user);
        await logout(by.jwt, token);
        expect(await live(by, other, grace[2]!)).toEqual([false, true, true]);
      }
    });

    it("reads the refresh cookie by the name the project gives it", async () => {
      cookieName = "site_session";
      const user = await newUser();
      const grace = await newUser("grace");
      const [by, own, hers] = [await signIn(user), await signIn(user), await signIn(grace)];
      await logout(by.jwt, own.refreshToken);
      const next = await signIn(user);
      await logout(next.jwt, hers.refreshToken);
      expect(await live(by, own, next, hers)).toEqual([false, false, false, false]);
    });

    it.each<[string, Row]>([
      ["the sign-in", {}],
      ["every one", { scope: "all" }],
      ["a device's", { deviceId: "phone" }],
    ])("fails where %s could not be ended, so that it is asked again", async (_, body) => {
      const user = await newUser();
      const { token } = await sessions().generateRefreshToken(String(user.id), "phone");
      const jwt = (await sessions().generateAccessToken(token)).token!;
      cleared.length = 0;
      const refused = new Error("the database is away");
      const stop = db.lifecycles.subscribe({
        models: [SESSION],
        beforeDeleteMany: () => {
          throw refused;
        },
      } as never) as unknown as () => void;
      try {
        await expect(logout(jwt, undefined, body)).rejects.toBe(refused);
      } finally {
        stop();
      }
      expect(cleared).toEqual([]);
      expect(await accepted(jwt)).toBe(true);
      await logout(jwt, undefined, body);
      expect(await accepted(jwt)).toBe(false);
      expect(cleared).toHaveLength(1);
    });

    it("leaves a logout of all, or of a device, what it was", async () => {
      const user = await newUser();
      const grace = await refreshed(await newUser("grace"));
      const [by, other] = [await signIn(user), await signIn(user)];
      const phone = await sessions().generateRefreshToken(String(user.id), "phone");
      await logout(by.jwt, grace[2]!.refreshToken, { deviceId: "phone" });
      expect(await live(by, other, grace[2]!)).toEqual([true, true, true]);
      expect(await sessions().isSessionActive(phone.sessionId)).toBe(false);
      await logout(by.jwt, grace[2]!.refreshToken, { scope: "all" });
      expect(await live(by, other, grace[2]!)).toEqual([false, false, true]);
    });

    it.each(["the account's own", "another account's"])(
      "leaves no child of a refresh under way as %s sign-in is signed out of by its cookie",
      async (whose) => {
        const user = await newUser();
        const by = await signIn(user);
        const { refreshToken } = await signIn(
          whose === "the account's own" ? user : await newUser("grace"),
        );
        const hold = holdAt("parent read");
        const refresh = settled(sessions().rotateRefreshToken(refreshToken!));
        await hold.reached;
        const ending = settled(logout(by.jwt, refreshToken));
        const waited = await after(ending);
        hold.release();
        await refresh;
        expect(await ending).not.toHaveProperty("failed");
        // SQLite runs one of the two at a time: the token is spent before the logout reads whether
        // it is good, so another account's sign-in goes on.
        const spent = server.client === "sqlite" && whose !== "the account's own";
        expect(await db.query(SESSION).count({})).toBe(spent ? 2 : 0);
        expect(waited).toBe("waiting");
      },
    );

    it("ends no session of another account, of another origin or of no such id", async () => {
      const user = await newUser();
      const other = await newUser("grace");
      const { jwt } = await signIn(user);
      const admin = await strapi.sessionManager("admin").generateRefreshToken(String(user.id));
      const id = String(user.id);
      expect(await sessions().revokeSessionById(String(other.id), of(jwt))).toBe(false);
      expect(await sessions().revokeSessionById(id, admin.sessionId)).toBe(false);
      expect(await sessions().revokeSessionById("99999", of(jwt))).toBe(false);
      // PostgreSQL refuses a query that holds one.
      expect(await sessions().revokeSessionById(id, "\0")).toBe(false);
      expect(await db.query(SESSION).count({})).toBe(2);
      expect(await strapi.sessionManager("admin").revokeSessionById(id, admin.sessionId)).toBe(
        true,
      );
    });

    it.each([
      [
        "its session is ended",
        (id: string, token: string) => sessions().revokeSessionById(id, of(token)),
      ],
      ["its device signs out", (id: string) => sessions().invalidateRefreshToken(id, "phone")],
      ["the account signs out everywhere", (id: string) => sessions().invalidateRefreshToken(id)],
    ])("leaves no child of a refresh under way as %s", async (_, finish) => {
      const user = await newUser();
      const id = String(user.id);
      const { token } = await sessions().generateRefreshToken(id, "phone");
      const hold = holdAt("parent read");
      const refresh = settled(sessions().rotateRefreshToken(token));
      await hold.reached;
      const ending = settled(finish(id, token));
      const waited = await after(ending);
      hold.release();
      await refresh;
      expect(await ending).not.toHaveProperty("failed");
      expect(await db.query(SESSION).count({})).toBe(0);
      expect(waited).toBe("waiting");
    });

    // A deployment's transactions may read from a snapshot taken before the sign-in's session is
    // there (PostgreSQL at repeatable read): the document service's do, whatever camis's own do.
    it.skipIf(server.client === "sqlite").each([
      ["a sign-in", (user: { email: string }) => signIn(user)],
      [
        "a refresh",
        (_: unknown, refreshToken: string) =>
          strapi.sessionManager("users-permissions").rotateRefreshToken(refreshToken),
      ],
    ])("leaves no session of %s that a change's snapshot does not show", async (_, begin) => {
      const user = await newUser();
      const { refreshToken } = await signIn(user);
      const hold = holdAt("snapshot taken");
      const change = settled(
        db.transaction(async () => {
          await db.query(USER).findOne({ where: { id: user.id } });
          await pause("snapshot taken");
          await db.query(USER).update({
            where: { id: user.id },
            data: { password: salted("new password") },
          });
        }) as Promise<unknown>,
      );
      await hold.reached;
      await begin(user, refreshToken!);
      hold.release();
      const outcome = (await change) as { failed?: Error };
      const sessions = await db.query(SESSION).count({});
      if (outcome.failed === undefined) expect(sessions).toBe(0);
      else {
        // Refused so that it can be sent again, the account as it was.
        expect(outcome.failed).toBeInstanceOf(errors.ApplicationError);
        expect(sessions).toBeGreaterThan(0);
        expect(await accepted((await signIn(user)).jwt)).toBe(true);
      }
    });

    // The snapshot of a transaction that waits is no longer the present, and of two accounts'
    // requests in a row one always comes first: an edit in the Content Manager would never be.
    it.skipIf(server.client === "sqlite").each([
      [
        "update",
        (id: number) =>
          db.query(USER).update({ where: { id }, data: { password: salted("new password") } }),
      ],
      ["delete", (id: number) => db.query(USER).delete({ where: { id } })],
    ])("lets the document service's %s wait for a sign-in, not fail", async (action, write) => {
      const user = await newUser();
      const hold = holdAt("snapshot taken");
      const change = documentCall(USER, action, async () => {
        await db.query(USER).findOne({ where: { id: user.id } });
        await pause("snapshot taken");
        await write(user.id);
      });
      await hold.reached;
      await signIn(user);
      hold.release();
      await change;
      if (action === "update") expect(await db.query(SESSION).count({})).toBe(0);
      expect(await db.query(USER).count({ where: { password: { $contains: "old" } } })).toBe(0);
    });

    // Code of the project's own, in a transaction that has read the account before another request
    // ends its sessions: at repeatable read its plain reads go on showing what was there.
    it.skipIf(server.client === "sqlite").each([
      [
        "an edit of its own account",
        (user: { id: number }) => services.user.edit(user.id, { password: "intruder's" }),
        (user: { email: string }) => changes[2]![1](user as never),
      ],
      [
        "a session",
        (user: { id: number }) =>
          strapi.sessionManager("users-permissions").generateRefreshToken(String(user.id)),
        (user: { id: number }) => endSessions(STRAPI, user.id),
      ],
    ])("refuses %s in a transaction begun before the sessions ended", async (_, write, change) => {
      const user = await newUser();
      const { jwt } = await signIn(user);
      const hold = holdAt("snapshot taken");
      const late = settled(
        signedIn(jwt, () =>
          db.transaction(async () => {
            await db.query(USER).findOne({ where: { id: user.id } });
            await db.query(STAMPS_MODEL.uid).findMany({});
            await pause("snapshot taken");
            return write(user);
          }),
        ),
      );
      await hold.reached;
      await change(user);
      hold.release();
      expect(await late).toMatchObject({ failed: expect.any(errors.ApplicationError) as unknown });
      expect(await db.query(SESSION).count({})).toBe(0);
      expect(await db.query(USER).count({ where: { password: { $contains: "intruder" } } })).toBe(
        0,
      );
    });

    // The account's first stamp, which the transaction's own reads do not show it has.
    it.skipIf(server.client === "sqlite")(
      "ends them for a change in a transaction begun before the account's first one",
      async () => {
        const user = await newUser();
        const hold = holdAt("snapshot taken");
        const change = settled(
          db.transaction(async () => {
            await db.query(STAMPS_MODEL.uid).findMany({});
            await pause("snapshot taken");
            await db
              .query(USER)
              .update({ where: { id: user.id }, data: { password: salted("second") } });
          }) as Promise<unknown>,
        );
        await hold.reached;
        await changes[2]![1](user);
        const { jwt } = await signIn(user, "new password");
        hold.release();
        const { failed } = (await change) as { failed?: Error };
        // PostgreSQL at repeatable read refuses it, to be sent again; MySQL makes the change.
        if (failed !== undefined) {
          expect(server).toMatchObject({ client: "postgres", isolation: "REPEATABLE READ" });
          expect(failed).toBeInstanceOf(errors.ApplicationError);
        }
        expect(await accepted(jwt)).toBe(failed !== undefined);
      },
    );

    it.each([
      ["once its deletion has begun", "owned rows found"],
      ["as its deletion begins", "parent read"],
    ])("deletes an account whose session is refreshed %s, and leaves none", async (_, where) => {
      const user = await newUser();
      const { jwt, refreshToken } = await signIn(user);
      await newNote(user);
      const deletion = () => settled(signedIn(jwt, () => deleteAccount(deleting, OWNED, user.id)));
      const refresh = () =>
        settled(strapi.sessionManager("users-permissions").rotateRefreshToken(refreshToken!));
      const deletionFirst = where === "owned rows found";
      const hold = holdAt(where);
      const first = (deletionFirst ? deletion : refresh)();
      await hold.reached;
      const second = (deletionFirst ? refresh : deletion)();
      await after(second);
      hold.release();
      const outcomes = [await first, await second];
      expect(outcomes[deletionFirst ? 0 : 1]).toMatchObject({ done: { id: user.id } });
      expect(await db.query(USER).count({})).toBe(0);
      expect(await db.query(SESSION).count({})).toBe(0);
    });

    // A write that sets a row's owner again holds the row and then wants the account's, which its
    // link refers to; the deletion holds the account and then wants the row.
    it.skipIf(server.client === "sqlite")(
      "deletes an account whose own row is written to it again meanwhile",
      async () => {
        const user = await newUser();
        const note = await newNote(user);
        const where = { id: note.id };
        const hold = holdAt("row written");
        const write = settled(
          db.transaction(async () => {
            await db.query(NOTE).update({ where, data: { title: "b" } });
            await pause("row written");
            await db.query(NOTE).update({ where, data: { owner: user.id } });
          }) as Promise<unknown>,
        );
        await hold.reached;
        const deletion = settled(request(() => deleteAccount(deleting, OWNED, user.id)));
        expect(await after(deletion)).toBe("waiting");
        hold.release();
        expect(await deletion).toMatchObject({ done: { id: user.id } });
        await write;
        expect(await db.query(USER).count({})).toBe(0);
        expect(await db.query(NOTE).count({})).toBe(0);
      },
    );

    it("asks to try again when another write is first each time, or in a transaction not its own", async () => {
      const user = await newUser();
      await newNote(user);
      let deletes = 0;
      const refusing = {
        ...deleting,
        documents: () => ({
          delete: async () => {
            deletes += 1;
            throw Object.assign(new Error("deadlock"), { code: "40P01" });
          },
        }),
      } as typeof deleting;
      const deletion = () => settled(deleteAccount(refusing, OWNED, user.id));
      const tryAgain = {
        failed: { name: "ApplicationError", message: expect.stringMatching(/: try again$/) },
      };
      expect(await deletion()).toMatchObject(tryAgain);
      expect(deletes).toBeGreaterThan(1);
      deletes = 0;
      expect(await (db.transaction(deletion) as Promise<unknown>)).toMatchObject(tryAgain);
      expect(deletes).toBe(1);
      expect(await db.query(USER).count({})).toBe(1);
    });

    it.skipIf(server.client === "sqlite")(
      "leaves no row made for an account while its deletion runs",
      async () => {
        const user = await newUser();
        await newNote(user);
        const hold = holdAt("owned rows found");
        const deletion = settled(request(() => deleteAccount(deleting, OWNED, user.id)));
        await hold.reached;
        const making = settled(
          db.transaction(() =>
            db.query(NOTE).create({ data: { documentId: "late", owner: user.id } }),
          ) as Promise<unknown>,
        );
        await after(making);
        hold.release();
        expect(await deletion).toMatchObject({ done: { id: user.id } });
        await making;
        expect(await db.query(NOTE).count({})).toBe(0);
      },
    );

    it("leaves the document service's other calls as they are", async () => {
      const inside: boolean[] = [];
      for (const [uid, action] of [
        [ROLE, "update"],
        [USER, "findOne"],
      ] as const)
        await middlewares[0]!({ uid, action }, async () => inside.push(db.inTransaction()));
      expect(inside).toEqual([false, false]);
    });

    it("leaves another origin's sessions, an administrator's, alone", async () => {
      const user = await newUser();
      const admin = strapi.sessionManager("admin");
      await admin.generateRefreshToken(String(user.id));
      await endSessions(STRAPI, user.id);
      expect(await db.query(SESSION).count({ where: { origin: "admin" } })).toBe(1);
    });

    it.each([
      ["a sign-in creates its session", "session created"],
      ["a refresh token rotates", "parent read"],
    ])("leaves no session when %s as the password changes", async (_, where) => {
      const user = await newUser();
      const { refreshToken } = await signIn(user);
      const hold = holdAt(where);
      const racing = settled(
        where === "parent read"
          ? strapi.sessionManager("users-permissions").rotateRefreshToken(refreshToken!)
          : signIn(user),
      );
      await hold.reached;
      const change = changes[2]![1](user);
      // The change waits for the session's transaction, then deletes what it created.
      expect(await after(settled(change))).toBe("waiting");
      hold.release();
      await racing;
      await change;
      expect(await db.query(SESSION).count({})).toBe(0);
    });
  });

  describe("with the default tokens", () => {
    beforeEach(() => {
      mode = "legacy-support";
    });

    it("takes a token from before the upgrade, which carries no stamp, until the first change", async () => {
      const user = await newUser();
      const earlier = encode({ id: user.id, iat: 1 });
      expect(await accepted(earlier)).toBe(true);
      await changes[0]![1](user);
      expect(await accepted(earlier)).toBe(false);
    });

    it("warns when code issues a token without reading its account in the request", async () => {
      const user = await newUser();
      const jwt = await request(async () => services.jwt.issue({ id: user.id }) as string);
      expect(await accepted(jwt)).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("read the account");
    });
  });
});
