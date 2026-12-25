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
      password: { type: "string" },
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
let failMail: ((mail: Mail) => boolean) | undefined;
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

const services = {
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
  documents: { use: () => undefined },
  config: { get: () => "legacy-support" },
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
    registries = {
      services: registry(services as never, () => strapi),
      controllers: registry({ "plugin::users-permissions.auth": {} }, () => strapi),
    };
    strapi = makeStrapi();
    (globalThis as { strapi?: unknown }).strapi = strapi;
    guardAccounts(strapi as unknown as AccountsStrapi, () =>
      db.lifecycles.subscribe({ models: [USER], afterUpdate: () => afterUserWrite?.() } as never),
    );
    guardEmailChanges(strapi as unknown as EmailChangeStrapi);
    mails = [];
    logged = [];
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
    for (const failing of ["ada.new@camis.test", "ada@camis.test"]) {
      failMail = ({ to }) => to === failing;
      const asked = await ask(ada, "ada.new@camis.test");
      expect(asked.body).toEqual({
        data: null,
        error: {
          status: 503,
          name: "ServiceUnavailableError",
          message: "Service Unavailable",
          details: {},
        },
      });
      expect(await pendingOf(ada)).toEqual([]);
    }
    expect(logged).toHaveLength(2);
    expect(logged.join()).not.toMatch(/@|code=/);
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
