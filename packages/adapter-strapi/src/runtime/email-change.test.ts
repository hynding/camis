import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emailChangeSettings } from "@camis/adapter-kernel";
import type { Database, Model } from "@strapi/database";
import { errors } from "@strapi/utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { guardAccounts, STAMPS_MODEL, type AccountsStrapi } from "./accounts";
import { emailChanges, guardEmailChanges, type EmailChangeStrapi } from "./email-change";
import { registry } from "./__fixtures__/registry";
import { openDatabase, SERVERS } from "./__fixtures__/servers";

// The change of address on Strapi's own query engine, over the databases accounts.test.ts uses, with
// stand-ins for users-permissions and the mailer. What an answer looks like over HTTP is held by
// EMAIL_CHANGE_VECTORS (scripts/email-change-smoke.ts); this holds interleavings and failures.

const USER = "plugin::users-permissions.user";
const CHANGE = "api::email-change.email-change";
const PASSWORD = "old password";

const models = [
  {
    uid: USER,
    singularName: "user",
    tableName: "up_users",
    attributes: {
      id: { type: "increments" },
      username: { type: "string" },
      email: { type: "string" },
      // The stand-in for its hash is as long as it.
      password: { type: "text" },
      resetPasswordToken: { type: "string" },
      confirmationToken: { type: "string" },
      confirmed: { type: "boolean" },
      blocked: { type: "boolean" },
    },
  },
  {
    uid: CHANGE,
    singularName: "email-change",
    tableName: "email_changes",
    attributes: {
      id: { type: "increments" },
      // As core's transform of a content type gives them.
      documentId: { type: "string", default: () => randomBytes(12).toString("hex") },
      publishedAt: { type: "datetime" },
      newEmail: { type: "string" },
      tokenHash: { type: "string" },
      accountStamp: { type: "string" },
      expiresAt: { type: "datetime" },
      owner: { type: "relation", relation: "manyToOne", target: USER },
    },
  },
  STAMPS_MODEL,
] as unknown as Model[];

type Row = Record<string, unknown>;
interface Mail {
  to: string;
  subject: string;
  text: string;
}
interface Ctx {
  state: { user?: { id: unknown } };
  request: { body?: unknown };
  status: number;
  body: { data?: Row | null; error?: Row };
  headers: Record<string, string>;
  set(name: string, value: string): void;
}

let db: Database;
let mails: Mail[] = [];
let logged: string[] = [];
let config = new Map<string, unknown>();
let failMail: ((mail: Mail) => boolean) | undefined;
let emitted: [event: string, info: Row][] = [];
type DocumentMiddleware = (
  call: { uid: string; action: string },
  next: () => Promise<unknown>,
) => unknown;
let middlewares: DocumentMiddleware[] = [];

/** A call of the document service: its middlewares, then `write` in a transaction of its own. */
const documentCall = (
  uid: string,
  action: string,
  write: () => Promise<unknown>,
): Promise<unknown> =>
  middlewares.reduceRight<() => Promise<unknown>>(
    (next, middleware) => async () => middleware({ uid, action }, next),
    () => db.transaction(write as never) as Promise<unknown>,
  )();
/** What runs once the runtime has checked a password, or sends a mail. */
let onPassword: (() => Promise<unknown>) | undefined;
let afterUserWrite: (() => unknown) | undefined;

// A salted form of the password, not a hash: nothing here needs one, only that each is new.
const salted = (password: unknown): string =>
  `${randomBytes(4).toString("hex")}:${String(password)}`;

const requests = new AsyncLocalStorage<Row>();
const settings = emailChangeSettings({
  document: {
    version: 1,
    contentTypes: [],
    components: [],
    accounts: { emailChange: {} },
  },
  roles: [{ name: "member", grants: [] }],
})!;

/** Core's roles of the admin: what those it seeds may do, on every type but those named. */
const contentTypeService = {
  getPermissionsWithNestedFields: (
    actions: { actionId: string; subjects: string[] }[],
    { restrictedSubjects = [] }: { restrictedSubjects?: string[] } = {},
  ) =>
    actions.flatMap(({ actionId, subjects }) =>
      subjects
        .filter((subject) => !restrictedSubjects.includes(subject))
        .map((subject) => `${actionId} ${subject}`),
    ),
};

const services = {
  "admin::content-type": contentTypeService,
  "plugin::users-permissions.user": {
    edit: (id: unknown, data: Row) =>
      db.query(USER).update({
        where: { id },
        data: {
          ...data,
          ...(data.password === undefined ? {} : { password: salted(data.password) }),
        },
      }),
    remove: (where: Row) => db.query(USER).delete({ where }),
    validatePassword: async (password: string, stored: string) => {
      const right = stored.slice(stored.indexOf(":") + 1) === password;
      await onPassword?.();
      return right;
    },
  },
  "plugin::users-permissions.jwt": {
    issue: () => "",
    verify: async (token: string) => ({ id: Number(token.split(":")[0]), ...stampOf(token) }),
  },
};
const stampOf = (token: string) => {
  const [, stamp] = token.split(":");
  return stamp === "" ? {} : { stamp };
};

let registries: { services: ReturnType<typeof registry>; controllers: ReturnType<typeof registry> };
const makeStrapi = () => ({
  db: {
    query: (uid: string) => db.query(uid),
    queryBuilder: (uid: string) => db.queryBuilder(uid),
    transaction: (work: never) => db.transaction(work),
    inTransaction: () => db.inTransaction(),
    getConnection: (table: string) => db.getConnection(table) as unknown,
    get metadata() {
      return db.metadata;
    },
    get lifecycles() {
      return db.lifecycles;
    },
    get dialect() {
      return db.dialect;
    },
  },
  get: (name: "models" | "services" | "controllers") =>
    name === "models" ? { add: () => undefined } : registries[name],
  documents: { use: (middleware: DocumentMiddleware) => void middlewares.push(middleware) },
  eventHub: { emit: async (event: string, info: Row) => void emitted.push([event, info]) },
  config: {
    get: (key: string, fallback?: unknown) =>
      key === "plugin::users-permissions.jwtManagement"
        ? "legacy-support"
        : (config.get(key) ?? fallback),
    set: (key: string, value: unknown) => void config.set(key, value),
  },
  requestContext: { get: () => requests.getStore() },
  sessionManager: Object.assign(
    () =>
      new (class {
        generateRefreshToken() {}
        rotateRefreshToken() {}
      })(),
    { hasOrigin: () => false },
  ),
  plugin: (name: string) => ({
    service: () =>
      name === "email"
        ? {
            send: async (mail: Mail) => {
              if (failMail?.(mail) === true) throw new Error(`550 no such box ${mail.to}`);
              mails.push(mail);
            },
          }
        : registries.services.get("plugin::users-permissions.user"),
  }),
  log: {
    warn: (message: string) => logged.push(message),
    error: (message: string) => logged.push(message),
  },
});
let strapi: ReturnType<typeof makeStrapi>;

const flow = () => emailChanges(strapi as unknown as EmailChangeStrapi, settings);

const newUser = async (name: string, more: Row = {}): Promise<{ id: number; email: string }> =>
  (await db.query(USER).create({
    data: {
      username: name,
      email: `${name}@camis.test`,
      password: salted(PASSWORD),
      confirmed: true,
      ...more,
    },
  })) as never;

const stamp = async (id: number): Promise<string> =>
  String((await db.query(STAMPS_MODEL.uid).findOne({ where: { account: id } }))?.stamp ?? "");

/** A handler run as a request, let in with the account's token as it is now. */
const call = async (
  action: "request" | "resend" | "confirm",
  user?: { id: number },
  body?: unknown,
): Promise<Ctx> => {
  const ctx: Ctx = {
    state: user === undefined ? {} : { user: { id: user.id } },
    request: { body },
    status: 200,
    body: {},
    headers: {},
    set(name, value) {
      this.headers[name] = value;
    },
  };
  await requests.run({}, async () => {
    if (user !== undefined) {
      const jwt = registries.services.get("plugin::users-permissions.jwt") as unknown as {
        verify(token: string): Promise<unknown>;
      };
      await jwt.verify(`${user.id}:${await stamp(user.id)}`);
    }
    await flow()[action](ctx as never);
  });
  return ctx;
};
const ask = (user: { id: number }, email: string, password = PASSWORD) =>
  call("request", user, { email, password });
const codeMailed = (index = -1): string => {
  const link = mails.filter((m) => m.text.includes("?code=")).at(index);
  return /\?code=([A-Za-z0-9_-]+)/.exec(link?.text ?? "")?.[1] ?? "no link";
};
const pendingOf = (user: { id: number }): Promise<Row[]> =>
  db.query(CHANGE).findMany({ where: { owner: user.id } }) as Promise<Row[]>;
const addressOf = async (user: { id: number }): Promise<unknown> =>
  (await db.query(USER).findOne({ where: { id: user.id } }))?.email;
const outcome = (ctx: Ctx): unknown =>
  ctx.status === 200 ? "ok" : `${ctx.status} ${String(ctx.body.error?.message)}`;
const UNAVAILABLE = {
  data: null,
  error: {
    status: 503,
    name: "ServiceUnavailableError",
    message: "Service Unavailable",
    details: {},
  },
};
/** A scheduled task the project's own config/server.ts names. */
const OWN_TASK = { task: () => undefined, options: { rule: "0 7 * * *" } };
const REFUSED = "400 This link is not valid, or has expired";

describe.each(SERVERS.filter((server) => server.url !== undefined))("on $name", (server) => {
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "camis-email-change-"));
    db = await openDatabase(server, directory, models);
  });
  beforeEach(async () => {
    await db.query(CHANGE).deleteMany({});
    await db.query(USER).deleteMany({});
    db.lifecycles.clear();
    middlewares = [];
    registries = {
      services: registry(services as never, () => strapi),
      controllers: registry({ "plugin::users-permissions.auth": {} }, () => strapi),
    };
    config = new Map([["server.cron.tasks", { digest: OWN_TASK }]]);
    strapi = makeStrapi();
    (globalThis as { strapi?: unknown }).strapi = strapi;
    guardAccounts(strapi as unknown as AccountsStrapi, () =>
      db.lifecycles.subscribe({ models: [USER], afterUpdate: () => afterUserWrite?.() } as never),
    );
    guardEmailChanges(strapi as unknown as EmailChangeStrapi);
    mails = [];
    logged = [];
    emitted = [];
    failMail = undefined;
    onPassword = undefined;
    afterUserWrite = undefined;
    vi.stubEnv("CAMIS_EMAIL_CHANGE_URL", "https://site.test/confirm");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });
  afterAll(async () => {
    await db.destroy();
    rmSync(directory, { recursive: true, force: true });
  });

  it("hashes no password over 4096 bytes, though it be the account's", async () => {
    // Two bytes each: what is hashed is measured, not its letters.
    const [longest, longer] = ["é".repeat(2048), "é".repeat(2048) + "x"];
    const ada = await newUser("ada", { password: salted(longest) });
    const bob = await newUser("bob", { password: salted(longer) });
    const checked = vi.fn(async () => undefined);
    onPassword = checked;
    expect(outcome(await ask(bob, "bob.new@camis.test", longer))).toBe(
      "400 The provided current password is invalid",
    );
    expect(checked).not.toHaveBeenCalled();
    expect(outcome(await ask(ada, "ada.new@camis.test", longest))).toBe("ok");
  });

  it("gives the code to no text but the link's, whatever one names", async () => {
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    const naming = { subject: "s", text: "{{url}} {{site}}" };
    const mailsOf = { ...settings.mails, taken: naming, asked: naming };
    const ctx = {
      state: { user: { id: ada.id } },
      request: { body: { email: bob.email, password: PASSWORD } },
      set: () => undefined,
    };
    await emailChanges(strapi as unknown as EmailChangeStrapi, {
      ...settings,
      mails: mailsOf,
    }).request(ctx as never);
    expect(mails.map(({ text }) => text)).toEqual(["{{url}} site.test", "{{url}} site.test"]);
  });

  it("changes the address by the code mailed to it, and keeps only the code's hash", async () => {
    const ada = await newUser("ada", { resetPasswordToken: "r", confirmationToken: "c" });
    const asked = await ask(ada, "Ada.New@camis.test");
    expect(asked.status).toBe(200);
    expect(asked.headers["Cache-Control"]).toBe("no-store");
    const code = codeMailed();
    expect(code).toHaveLength(43);
    const [row] = await pendingOf(ada);
    expect(row).toMatchObject({
      newEmail: "ada.new@camis.test",
      tokenHash: createHash("sha256").update(code).digest("hex"),
    });
    expect(String(row!.documentId)).toMatch(/^[a-z0-9]{24}$/);
    expect(JSON.stringify([row, asked.body])).not.toContain(code);

    const before = await stamp(ada.id);
    const confirmed = await call("confirm", undefined, { token: code });
    expect(confirmed.body).toEqual({ data: { email: "ada.new@camis.test" } });
    expect(await db.query(USER).findOne({ where: { id: ada.id } })).toMatchObject({
      email: "ada.new@camis.test",
      username: "ada",
      confirmed: true,
      resetPasswordToken: null,
      confirmationToken: null,
    });
    expect(await stamp(ada.id)).not.toBe(before);
    expect(await pendingOf(ada)).toEqual([]);
    expect(mails.map((m) => m.to)).toEqual([
      "ada.new@camis.test",
      "ada@camis.test",
      "ada@camis.test",
    ]);
  });

  it("confirms once of many at the same moment", async () => {
    const ada = await newUser("ada");
    await ask(ada, "ada.new@camis.test");
    const token = codeMailed();
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => call("confirm", undefined, { token })),
    );
    expect(answers.map(outcome).sort()).toEqual([...Array<string>(5).fill(REFUSED), "ok"]);
    expect(mails.filter((m) => m.subject.includes("has changed"))).toHaveLength(1);
  });

  it("keeps the changes many accounts ask for at the same moment", async () => {
    const names = ["ada", "bob", "cleo", "dina", "emil", "fay"];
    const users = await Promise.all(names.map((name) => newUser(name)));
    const answers = await Promise.all(users.map((user, i) => ask(user, `new${i}@camis.test`)));
    expect(answers.map(outcome)).toEqual(names.map(() => "ok"));
    const codes = names.map((_, i) => {
      const mail = mails.find((m) => m.to === `new${i}@camis.test`)!;
      return /code=(\S+)/.exec(mail.text)![1];
    });
    const confirmed = await Promise.all(
      codes.map((token) => call("confirm", undefined, { token })),
    );
    expect(confirmed.map(outcome)).toEqual(names.map(() => "ok"));
  });

  it("keeps one change of two asked for by one account at the same moment", async () => {
    const ada = await newUser("ada");
    const answers = await Promise.all(["one", "two"].map((name) => ask(ada, `${name}@camis.test`)));
    expect(answers.map(outcome)).toEqual(["ok", "ok"]);
    expect(await pendingOf(ada)).toHaveLength(1);
  });

  it("gives one address to one of the accounts confirming it at the same moment", async () => {
    const users = await Promise.all(["ada", "bob", "cleo", "dina"].map((name) => newUser(name)));
    const codes: string[] = [];
    for (const user of users) {
      await ask(user, "wanted@camis.test");
      codes.push(codeMailed());
    }
    const answers = await Promise.all(codes.map((token) => call("confirm", undefined, { token })));
    expect(answers.map(outcome).sort()).toEqual([...Array<string>(3).fill(REFUSED), "ok"]);
    const holding = await db.query(USER).findMany({ where: { email: "wanted@camis.test" } });
    expect(holding).toHaveLength(1);
  });

  it.each<[string, (user: { id: number }) => Promise<unknown>]>([
    [
      "a password written through the query engine",
      ({ id }) => db.query(USER).update({ where: { id }, data: { password: salted("new") } }),
    ],
    [
      "a password written in a transaction",
      ({ id }) =>
        db.transaction(() =>
          db.query(USER).update({ where: { id }, data: { password: salted("new") } }),
        ),
    ],
    [
      "another address",
      ({ id }) => db.query(USER).update({ where: { id }, data: { email: "moved@camis.test" } }),
    ],
    [
      "the user service's edit",
      ({ id }) =>
        (
          registries.services.get(
            "plugin::users-permissions.user",
          ) as never as (typeof services)["plugin::users-permissions.user"]
        ).edit(id, { password: "new" }),
    ],
    ["the account's removal", ({ id }) => db.query(USER).delete({ where: { id } })],
    ["a removal of many", ({ id }) => db.query(USER).deleteMany({ where: { id: { $in: [id] } } })],
  ])("ends with %s, and another account's does not", async (_, change) => {
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    await ask(ada, "ada.new@camis.test");
    const token = codeMailed();
    await ask(bob, "bob.new@camis.test");
    await change(ada);
    expect(await db.query(CHANGE).count({})).toBe(1);
    expect(await pendingOf(bob)).toHaveLength(1);
    expect(outcome(await call("confirm", undefined, { token }))).toBe(REFUSED);
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe("ok");
  });

  it("refuses a code of other credentials, where no lifecycle deleted the row", async () => {
    const ada = await newUser("ada");
    await ask(ada, "ada.new@camis.test");
    // As a write while a data transfer keeps Strapi's lifecycles from running.
    db.lifecycles.disable();
    await db.query(STAMPS_MODEL.uid).create({ data: { account: ada.id, stamp: "another" } });
    db.lifecycles.enable();
    expect(outcome(await call("resend", ada))).toBe("404 No change of address is waiting");
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe(REFUSED);
    expect(await addressOf(ada)).toBe("ada@camis.test");
  });

  it("keeps nothing for a request whose session ends as its password is checked", async () => {
    const ada = await newUser("ada");
    // By another request: the one that makes a change goes on with the account as it then is.
    onPassword = () =>
      requests.run({}, async () => {
        await db.query(USER).update({ where: { id: ada.id }, data: { password: salted("new") } });
      });
    await expect(ask(ada, "intruder@camis.test")).rejects.toThrow(errors.UnauthorizedError);
    expect(await pendingOf(ada)).toEqual([]);
    expect(mails).toEqual([]);
  });

  it("refuses an address taken since the link was mailed, and forgets the change", async () => {
    const ada = await newUser("ada");
    await ask(ada, "wanted@camis.test");
    await newUser("bob", { email: "Wanted@camis.test" });
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe(REFUSED);
    expect(await pendingOf(ada)).toEqual([]);
    expect(await addressOf(ada)).toBe("ada@camis.test");
  });

  it("reads % and _ in an address as they stand", async () => {
    const ada = await newUser("ada");
    await newUser("bob", { email: "axb@camis.test" });
    for (const email of ["a_b@camis.test", "%@camis.test"]) {
      await ask(ada, email);
      expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe("ok");
    }
  });

  it("confirms nothing for a blocked account", async () => {
    const ada = await newUser("ada");
    await ask(ada, "ada.new@camis.test");
    await db.query(USER).update({ where: { id: ada.id }, data: { blocked: true } });
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe(REFUSED);
  });

  it("keeps the old address and the link where a project's hook throws", async () => {
    const ada = await newUser("ada");
    await ask(ada, "ada.new@camis.test");
    afterUserWrite = () => {
      throw new errors.ApplicationError("not in this project");
    };
    await expect(call("confirm", undefined, { token: codeMailed() })).rejects.toThrow(
      "not in this project",
    );
    afterUserWrite = undefined;
    expect(await addressOf(ada)).toBe("ada@camis.test");
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe("ok");
  });

  it("answers 503 and keeps nothing where a mail fails, and logs neither address nor code", async () => {
    const ada = await newUser("ada");
    failMail = ({ to }) => to === "ada.new@camis.test";
    const asked = await ask(ada, "ada.new@camis.test");
    expect(asked.body).toEqual(UNAVAILABLE);
    expect(await pendingOf(ada)).toEqual([]);
    expect(mails).toEqual([]);
    expect(logged).toHaveLength(1);
    expect(logged.join()).not.toMatch(/@|code=/);
  });

  it("changes an address whose mailbox refuses the notice, which is logged by its reason", async () => {
    const ada = await newUser("ada");
    failMail = ({ to }) => to === "ada@camis.test";
    expect(outcome(await ask(ada, "ada.new@camis.test"))).toBe("ok");
    expect(logged).toHaveLength(1);
    expect(logged.join()).not.toMatch(/@|code=/);
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe("ok");
    expect(await addressOf(ada)).toBe("ada.new@camis.test");
  });

  it("logs an error of another's making by its name alone", async () => {
    const ada = await newUser("ada");
    onPassword = () => Promise.reject(new TypeError("ada.new@camis.test ?code=x"));
    expect((await ask(ada, "ada.new@camis.test")).body).toEqual(UNAVAILABLE);
    expect(logged).toEqual(["camis: a change of address was answered 503: it failed (TypeError)"]);
  });

  it("lets a change stand whose last notice fails", async () => {
    const ada = await newUser("ada");
    await ask(ada, "ada.new@camis.test");
    failMail = () => true;
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe("ok");
    expect(await addressOf(ada)).toBe("ada.new@camis.test");
    expect(logged.join()).not.toMatch(/@|code=/);
  });

  it.each([
    undefined,
    "",
    "http://site.test/confirm",
    "https://site.test/confirm?x=1",
    "https://site.test/confirm?",
    "https://site.test/confirm#x",
    "https://me:it@site.test/confirm",
    "javascript:alert(1)",
    "site.test/confirm",
  ])("mails no link to %s", async (url) => {
    vi.stubEnv("CAMIS_EMAIL_CHANGE_URL", url);
    const ada = await newUser("ada");
    expect((await ask(ada, "ada.new@camis.test")).status).toBe(503);
    expect(await pendingOf(ada)).toEqual([]);
    expect(mails).toEqual([]);
  });

  it.each(["http://localhost:5173/confirm", "http://127.0.0.1/confirm", "http://[::1]/confirm"])(
    "mails a link to this machine at %s",
    async (url) => {
      vi.stubEnv("CAMIS_EMAIL_CHANGE_URL", url);
      await ask(await newUser("ada"), "ada.new@camis.test");
      expect(mails[0]!.text).toContain(`${url}?code=`);
    },
  );

  it("takes CAMIS_EMAIL_CHANGE_PER_HOUR turns an hour of each account", async () => {
    vi.stubEnv("CAMIS_EMAIL_CHANGE_PER_HOUR", "2");
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    expect(outcome(await ask(ada, "ada.new@camis.test", "wrong"))).toBe(
      "400 The provided current password is invalid",
    );
    expect(outcome(await ask(ada, "ada.new@camis.test"))).toBe("ok");
    const limited = await call("resend", ada);
    expect(outcome(limited)).toBe("429 Too many requests, please try again later.");
    expect(Number(limited.headers["Retry-After"])).toBeGreaterThan(3500);
    expect(outcome(await ask(bob, "bob.new@camis.test"))).toBe("ok");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_600_001 });
    expect(outcome(await ask(ada, "ada.new@camis.test"))).toBe("ok");
  });

  it("skips a mail over CAMIS_ACCOUNT_MAIL_PER_HOUR to one address, and keeps the link sent", async () => {
    vi.stubEnv("CAMIS_ACCOUNT_MAIL_PER_HOUR", "2");
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    await ask(ada, "wanted@camis.test");
    await call("resend", ada);
    const token = codeMailed();
    const count = mails.length;
    const again = await call("resend", ada);
    expect(outcome(again)).toBe("ok");
    expect(again.body.data).toMatchObject({ email: "wanted@camis.test" });
    // Whoever asks: only the asking account's own address is told.
    expect(outcome(await ask(bob, "wanted@camis.test"))).toBe("ok");
    expect(mails.slice(count).map((m) => m.to)).toEqual(["bob@camis.test"]);
    expect(outcome(await call("confirm", undefined, { token }))).toBe("ok");
  });

  it("asks nothing for a request that is no account's: a guest's, an API token's", async () => {
    // The first account of all, which a token must not be taken for.
    const first = await newUser("first");
    await db.query(USER).update({ where: { id: first.id }, data: { username: "first" } });
    for (const user of [undefined, null, {}, { id: undefined }, { id: null }])
      for (const action of ["request", "resend"] as const) {
        const ctx = {
          state: { user },
          request: { body: { email: "n@camis.test", password: PASSWORD } },
          status: 200,
          body: {},
          set: () => undefined,
        };
        await flow()[action](ctx as never);
        expect(outcome(ctx as never)).toBe("403 Forbidden");
      }
    expect(await db.query(CHANGE).count({})).toBe(0);
    expect(mails).toEqual([]);
  });

  it("confirms an account that was not, by the code its new address was sent", async () => {
    const ada = await newUser("ada", { confirmed: false });
    await ask(ada, "ada.new@camis.test");
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe("ok");
    expect(await db.query(USER).findOne({ where: { id: ada.id } })).toMatchObject({
      confirmed: true,
    });
  });

  it("moves a username that was the old address, which would go on signing in", async () => {
    const ada = await newUser("ada", { username: "Ada@camis.test" });
    await ask(ada, "ada.new@camis.test");
    await call("confirm", undefined, { token: codeMailed() });
    expect(await db.query(USER).findOne({ where: { id: ada.id } })).toMatchObject({
      username: "ada.new@camis.test",
    });
  });

  it("takes an address that is only another account's username for one in use", async () => {
    const ada = await newUser("ada");
    await newUser("bob", { username: "Wanted@camis.test" });
    expect(outcome(await ask(ada, "wanted@camis.test"))).toBe("ok");
    expect(mails.map((m) => [m.to, m.text.includes("code=")])).toEqual([
      ["wanted@camis.test", false],
      ["ada@camis.test", false],
    ]);
  });

  it("refuses an address that became another account's username since", async () => {
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    await ask(ada, "wanted@camis.test");
    await db.query(USER).update({ where: { id: bob.id }, data: { username: "Wanted@camis.test" } });
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe(REFUSED);
    expect(await addressOf(ada)).toBe("ada@camis.test");
  });

  it("refuses a code whose half hour is over, and the account's own address", async () => {
    const ada = await newUser("ada");
    expect(outcome(await ask(ada, "Ada@camis.test"))).toBe(
      "400 email is the account's address already",
    );
    await ask(ada, "ada.new@camis.test");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30 * 60_000 + 1000 });
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe(REFUSED);
    expect(outcome(await call("resend", ada))).toBe("404 No change of address is waiting");
  });

  it("ends with a second change of credentials, as with the first", async () => {
    const ada = await newUser("ada");
    for (const password of ["one", "two"]) {
      await ask(ada, "ada.new@camis.test");
      await db.query(USER).update({ where: { id: ada.id }, data: { password: salted(password) } });
      expect(await db.query(CHANGE).count({})).toBe(0);
      await db.query(USER).update({ where: { id: ada.id }, data: { password: salted(PASSWORD) } });
    }
  });

  // The takeover of #162's review: neither account ever changed its credentials, so their stamps
  // are the same, none.
  it("changes no account but the one that asked, whose ever its row is made", async () => {
    const [mallory, victim] = [await newUser("mallory"), await newUser("victim")];
    await ask(mallory, "mine@camis.test");
    const [row] = await pendingOf(mallory);
    await db.query(CHANGE).update({ where: { id: row!.id }, data: { owner: victim.id } });
    expect(await pendingOf(victim)).toHaveLength(1);
    expect(outcome(await call("resend", victim))).toBe("404 No change of address is waiting");
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe(REFUSED);
    expect(await addressOf(victim)).toBe("victim@camis.test");
    expect(await addressOf(mallory)).toBe("mallory@camis.test");
  });

  it.each(["create", "update", "clone", "publish", "unpublish", "discardDraft"])(
    "refuses the document service's %s of a change, whoever asks",
    async (action) => {
      const write = vi.fn(async () => "written");
      await expect(documentCall(CHANGE, action, write)).rejects.toThrow(errors.ForbiddenError);
      expect(write).not.toHaveBeenCalled();
      expect(await documentCall("api::note.note", action, write)).toBe("written");
    },
  );

  it("leaves its reads and its removal to the document service", async () => {
    for (const action of ["findOne", "findFirst", "findMany", "count", "delete"])
      expect(await documentCall(CHANGE, action, async () => action)).toBe(action);
  });

  it("keeps the type from the roles the admin seeds, as Strapi does its users", () => {
    const service = registries.services.get(
      "admin::content-type",
    ) as unknown as typeof contentTypeService;
    const actions = [{ actionId: "read", subjects: ["api::note.note", CHANGE, USER] }];
    expect(service.getPermissionsWithNestedFields(actions, { restrictedSubjects: [USER] })).toEqual(
      ["read api::note.note"],
    );
    // The super administrator's.
    expect(service.getPermissionsWithNestedFields(actions)).toHaveLength(3);
  });

  it("leaves the address out of what a webhook is sent", async () => {
    const entry = { documentId: "d", newEmail: "n@camis.test" };
    await strapi.eventHub.emit("entry.delete", { uid: CHANGE, model: "email-change", entry });
    await strapi.eventHub.emit("entry.delete", { uid: "api::note.note", entry });
    await strapi.eventHub.emit("trigger-test", undefined as never);
    expect(emitted).toEqual([
      ["entry.delete", { uid: CHANGE, model: "email-change", entry: { documentId: "d" } }],
      ["entry.delete", { uid: "api::note.note", entry }],
      ["trigger-test", undefined],
    ]);
    expect(entry.newEmail).toBe("n@camis.test");
  });

  it("asks the database the same of an address in use as of a free one", async () => {
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    const statements = async (email: string): Promise<string[]> => {
      const seen: string[] = [];
      const see = ({ sql }: { sql: string }) => void seen.push(sql);
      db.connection.on("query", see);
      try {
        await ask(ada, email);
      } finally {
        db.connection.off("query", see);
      }
      return seen;
    };
    await statements("first@camis.test");
    const free = await statements("free@camis.test");
    expect(await statements(bob.email)).toEqual(free);
    const looked = free.findIndex((sql) => sql.includes("lower("));
    // Every account is read: a query for one that has it stops at the first.
    expect(free[looked]).toMatch(/count\(/);
    expect(free[looked]).not.toMatch(/limit/);
    // It takes a while on a large table, which no other write of the account waits for.
    if (server.client !== "sqlite")
      expect(free.findIndex((sql) => sql.includes("for update"))).toBeGreaterThan(looked);
  });

  it("deletes the changes that expired, whoever's, as another is asked for", async () => {
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    await ask(ada, "ada.new@camis.test");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_600_001 });
    await ask(bob, "bob.new@camis.test");
    expect(await pendingOf(ada)).toEqual([]);
    expect(await pendingOf(bob)).toHaveLength(1);
    expect(await db.query(CHANGE).count({})).toBe(1);
  });

  /** Calls `seen` as a sweep looks for the changes that are over, in place of the look if it throws. */
  const onSweep = (seen: () => void): void => {
    const query = strapi.db.query;
    strapi.db.query = (uid) => {
      const found = query(uid);
      const findMany = async (params: { where?: Row }) => {
        if (params.where?.$or !== undefined) seen();
        return found.findMany(params as never) as Promise<Row[]>;
      };
      return uid === CHANGE ? ({ ...found, findMany } as unknown as typeof found) : found;
    };
  };

  it("answers an ask that is kept, though the sweep after it fails", async () => {
    const ada = await newUser("ada");
    onSweep(() => {
      throw Object.assign(new TypeError("ada.new@camis.test"), { code: "40P01" });
    });
    expect(outcome(await ask(ada, "ada.new@camis.test"))).toBe("ok");
    expect(await pendingOf(ada)).toHaveLength(1);
    expect(logged).toEqual([
      "camis: changes of address that are over were not deleted (TypeError)",
    ]);
    expect(outcome(await call("confirm", undefined, { token: codeMailed() }))).toBe("ok");
  });

  /** The task as Strapi's cron runs it. */
  const daily = async (): Promise<void> => {
    const tasks = config.get("server.cron.tasks") as Record<
      string,
      { task(): Promise<void>; options: { rule: string } }
    >;
    await tasks.camisEmailChangeSweep!.task();
  };

  it("is swept each day, beside the project's own tasks", () => {
    expect(config.get("server.cron.tasks")).toEqual({
      digest: OWN_TASK,
      camisEmailChangeSweep: {
        task: expect.any(Function) as unknown,
        options: { rule: "41 3 * * *" },
      },
    });
  });

  it("deletes each day every change that expired or is no account's, and no other", async () => {
    const ada = await newUser("ada");
    const over = new Date(Date.now() - 1);
    for (let i = 0; i < 230; i += 1)
      await db.query(CHANGE).create({
        data: {
          newEmail: `over${i}@camis.test`,
          owner: i % 2 === 0 ? ada.id : null,
          expiresAt: over,
        },
      });
    const later = new Date(Date.now() + 60_000);
    await db.query(CHANGE).create({ data: { newEmail: "nobody@camis.test", expiresAt: later } });
    await ask(await newUser("bob"), "bob.new@camis.test");
    await daily();
    const left = (await db.query(CHANGE).findMany({})) as Row[];
    expect(left.map(({ newEmail }) => newEmail)).toEqual(["bob.new@camis.test"]);
    expect(logged).toEqual([]);
  });

  it("deletes the others where one cannot be, and says so without failing", async () => {
    const make = async (newEmail: string): Promise<unknown> =>
      ((await db.query(CHANGE).create({ data: { newEmail, expiresAt: new Date(0) } })) as Row).id;
    const [stuck] = [await make("ada.new@camis.test"), await make("bob.new@camis.test")];
    db.lifecycles.subscribe({
      models: [CHANGE],
      beforeDeleteMany: ({ params }: { params: { where?: { id?: unknown } } }) => {
        if (params.where?.id === stuck) throw new TypeError("ada.new@camis.test");
      },
    } as never);
    await daily();
    const left = (await db.query(CHANGE).findMany({})) as Row[];
    expect(left.map(({ id }) => id)).toEqual([stuck]);
    expect(logged).toEqual([
      "camis: changes of address that are over were not deleted (TypeError)",
    ]);
    onSweep(() => {
      throw new RangeError("ada.new@camis.test");
    });
    await expect(daily()).resolves.toBeUndefined();
    expect(logged.at(-1)).toContain("(RangeError)");
  });

  it("sweeps after a removal once the caller's transaction is committed, not within it", async () => {
    const [ada, bob] = [await newUser("ada"), await newUser("bob")];
    await db.query(CHANGE).create({ data: { newEmail: "nobody@camis.test" } });
    const order: string[] = [];
    onSweep(() => void order.push("swept"));
    const undone = db.transaction(async () => {
      await db.query(USER).delete({ where: { id: ada.id } });
      throw new Error("undone");
    });
    await expect(undone).rejects.toThrow("undone");
    await db.transaction(async () => {
      await db.query(USER).delete({ where: { id: bob.id } });
      order.push("written");
    });
    await vi.waitFor(async () => expect(await db.query(CHANGE).count({})).toBe(0));
    expect(order).toEqual(["written", "swept"]);
  });

  it("asks to try again a removal of an account that the document service's own delete is refused", async () => {
    const refused = Object.assign(new Error("deadlock detected"), { code: "40P01" });
    const failed = new Error("another failure");
    const remove = (uid: string, error: Error) =>
      documentCall(uid, "delete", async () => {
        throw error;
      });
    await expect(remove(USER, refused)).rejects.toMatchObject({
      name: "ApplicationError",
      message: "The account was changed at the same time: try again",
      code: "40P01",
    });
    await expect(remove(USER, failed)).rejects.toBe(failed);
    await expect(remove("api::note.note", refused)).rejects.toBe(refused);
  });

  const removals: [string, (ids: number[]) => Promise<unknown>][] = [
    [
      "the document service",
      ([id]) => documentCall(USER, "delete", () => db.query(USER).delete({ where: { id } })),
    ],
    [
      "the user service",
      ([id]) =>
        (
          registries.services.get(
            "plugin::users-permissions.user",
          ) as never as (typeof services)["plugin::users-permissions.user"]
        ).remove({ id }),
    ],
    ["the query engine", ([id]) => db.query(USER).delete({ where: { id } })],
    [
      "a transaction of the caller's",
      (ids) =>
        db.transaction(() => db.query(USER).deleteMany({ where: { id: { $in: ids } } }) as never),
    ],
    ["a removal of many", (ids) => db.query(USER).deleteMany({ where: { id: { $in: ids } } })],
  ];

  /**
   * What refuses a removal beside another write asks to try again, in a request; the query engine's
   * own delete, at repeatable read on PostgreSQL, is refused by the database itself.
   */
  const expectTryAgain = (reason: unknown, how: string): void => {
    const own = ["the document service", "the user service"].includes(how);
    if (own || server.isolation !== "REPEATABLE READ" || server.client !== "postgres")
      expect(reason).toBeInstanceOf(errors.ApplicationError);
    else expect(["40001", "40P01"]).toContain((reason as { code: unknown }).code);
  };

  it.each(removals)("leaves no row of an account removed by %s as it asks", async (how, remove) => {
    for (let round = 0; round < 6; round += 1) {
      const ada = await newUser(`ada${round}`);
      const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const [asked, removed] = await Promise.allSettled([
        ask(ada, `new${round}@camis.test`),
        pause(round * 2).then(() => remove([ada.id])),
      ]);
      expect(asked.status).toBe("fulfilled");
      if (removed.status === "rejected") expectTryAgain(removed.reason, how);
      if ((await db.query(USER).findOne({ where: { id: ada.id } })) === null)
        await vi.waitFor(async () =>
          expect(
            await db.query(CHANGE).count({ where: { newEmail: `new${round}@camis.test` } }),
          ).toBe(0),
        );
    }
  });

  it.each(removals)(
    "removes an account by %s as it confirms, one of them first",
    async (how, remove) => {
      for (let round = 0; round < 6; round += 1) {
        const users = [await newUser(`a${round}`), await newUser(`b${round}`)];
        const tokens: string[] = [];
        for (const [i, user] of users.entries()) {
          await ask(user, `new${i}-${round}@camis.test`);
          tokens.push(codeMailed());
        }
        const settled = await Promise.allSettled([
          ...tokens.map((token) => call("confirm", undefined, { token })),
          remove(users.map(({ id }) => id)),
        ]);
        for (const { status, ...rest } of settled)
          if (status === "rejected") expectTryAgain((rest as { reason: unknown }).reason, how);
          else
            expect(["ok", REFUSED]).toContain(
              (rest as { value: Ctx | null }).value?.body === undefined
                ? "ok"
                : outcome((rest as { value: Ctx }).value),
            );
        await db.query(USER).deleteMany({ where: { id: { $in: users.map(({ id }) => id) } } });
        await vi.waitFor(async () => expect(await db.query(CHANGE).count({})).toBe(0));
      }
    },
  );

  it("refuses a wrong password of any kind by a turn, and an account that has none", async () => {
    vi.stubEnv("CAMIS_EMAIL_CHANGE_PER_HOUR", "100");
    const ada = await newUser("ada");
    for (const password of [undefined, "", null, 7, ["old password"], "x".repeat(4097)])
      expect(outcome(await call("request", ada, { email: "n@camis.test", password }))).toBe(
        "400 The provided current password is invalid",
      );
    const social = await newUser("social", { password: null });
    expect(outcome(await ask(social, "n@camis.test"))).toBe(
      "400 The provided current password is invalid",
    );
  });
});
