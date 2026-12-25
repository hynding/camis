import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limitAccounts, type LimitsStrapi } from "./limits";
import { registry, withAction, type Registry } from "./__fixtures__/registry";

// The limits per account (issue #159), around users-permissions' controllers as Strapi calls them.

type Row = Record<string, unknown>;
interface Context {
  request: { body: unknown };
  params: Row;
  state: { user?: { id: number } };
  headers: Row;
  sent?: unknown;
  set(name: string, value: string): void;
  send(body: unknown): void;
}

let ran: string[];
/** The name each action was given. */
let asked: unknown[];
/** The accounts, and how their database compares a name: by its first letters alone. */
let accounts: { id: number; provider: string; username: string; email: string }[];
const users = {
  findOne: async ({ where }: { where: Row }) => {
    const alike = (stored: string, given: unknown) => bare(stored) === bare(String(given));
    const names = (where.$or ?? [where]) as Row[];
    return (
      accounts.find(
        (account) =>
          (where.provider === undefined || account.provider === where.provider) &&
          names.some(
            ({ email, username }) =>
              (email !== undefined && alike(account.email, email)) ||
              (username !== undefined && alike(account.username, username)),
          ),
      ) ?? null
    );
  },
};
/** As MySQL's utf8mb4_unicode_ci: no case, accents or ignorable characters, and ß is ss. */
const bare = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[\p{Mn}\p{Cc}\p{Cf}]/gu, "")
    .trimEnd()
    .toLowerCase()
    .replace(/ß/g, "ss");
const action =
  (name: string) =>
  async (ctx?: Context): Promise<void> => {
    ran.push(name);
    const body = ctx?.request.body as Row | undefined;
    asked.push(body?.identifier ?? body?.email);
  };
/** The controllers of a server that has just started: each has counts of its own. */
const server = (
  /** What other files of the project register after camis's limits. */
  register: (controllers: Registry, strapi: LimitsStrapi) => void = () => undefined,
): ((name: string, sent?: Partial<Context>) => Promise<Context>) => {
  const controllers = registry(
    {
      "plugin::users-permissions.auth": () => ({
        callback: action("callback"),
        changePassword: action("changePassword"),
        forgotPassword: action("forgotPassword"),
        sendEmailConfirmation: action("sendEmailConfirmation"),
      }),
      "plugin::users-permissions.user": { find: action("find") },
    },
    () => strapi,
  );
  const strapi = { get: () => controllers, db: { query: () => users } };
  limitAccounts(strapi);
  // Account deletion registered since, as camis does for a protected copy of the extension that
  // lacks it: the second call limits it, and counts nothing else twice.
  controllers.extend("plugin::users-permissions.user", (user) =>
    withAction(user, { destroyMe: action("destroyMe") }),
  );
  limitAccounts(strapi);
  register(controllers, strapi);
  const actionOf = (name: string) =>
    (controllers.get("plugin::users-permissions.auth")[name] ??
      controllers.get("plugin::users-permissions.user")[name]) as (ctx: Context) => Promise<void>;
  return async (name, sent = {}) => {
    const ctx: Context = {
      request: { body: {} },
      params: {},
      state: {},
      headers: {},
      set: (header, value) => void (ctx.headers[header] = value),
      send: (body) => void (ctx.sent = body),
      ...sent,
    };
    await actionOf(name)(ctx).catch((error: Error) => {
      ctx.sent = error;
    });
    return ctx;
  };
};
const body = (value: unknown): Partial<Context> => ({ request: { body: value } });
const refused = expect.objectContaining({ name: "RateLimitError" }) as unknown;

beforeEach(() => {
  ran = [];
  asked = [];
  accounts = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the limits per account on Strapi", () => {
  it("are off until set, and where the setting is no number", async () => {
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "many");
    const call = server();
    for (let i = 0; i < 50; i += 1) {
      await call("callback", body({ identifier: "ada", password: "x" }));
      await call("changePassword", { state: { user: { id: 1 } } });
      await call("forgotPassword", body({ email: "ada@example.test" }));
    }
    expect(ran).toHaveLength(150);
  });

  it("count sign-ins per name given, however it is written, for an hour", async () => {
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "3");
    const call = server();
    const signIn = async (identifier: unknown, params: Row = {}): Promise<Context> =>
      call("callback", { ...body({ identifier, password: "x" }), params });
    for (const name of ["Ada@example.test", " ada@example.test", "\u00e1da@example.test"])
      expect((await signIn(name)).sent).toBeUndefined();
    const last = await signIn("ada@example.test");
    expect(last.sent).toEqual(refused);
    expect(last.headers).toEqual({ "Retry-After": "3600" });
    // Another name, an answer from a provider and a body Strapi refuses itself have no such turn.
    await signIn("grace");
    await signIn("ada@example.test", { provider: "github" });
    await signIn(undefined);
    expect(ran).toHaveLength(6);
    vi.advanceTimersByTime(3_599_000);
    expect((await signIn("ada@example.test")).headers).toEqual({ "Retry-After": "1" });
    vi.advanceTimersByTime(1_000);
    expect((await signIn("ada@example.test")).sent).toBeUndefined();
  });

  it("count a change of password and the account's deletion together, per account", async () => {
    vi.stubEnv("CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR", "2");
    const call = server();
    const as = (id: number): Partial<Context> => ({ state: { user: { id } } });
    await call("changePassword", as(1));
    await call("destroyMe", as(1));
    expect((await call("changePassword", as(1))).sent).toEqual(refused);
    expect((await call("destroyMe", as(1))).sent).toEqual(refused);
    await call("changePassword", as(2));
    // A request with no session is Strapi's to refuse.
    await call("changePassword");
    expect(ran).toEqual(["changePassword", "destroyMe", "changePassword", "changePassword"]);
  });

  // A protected extension may keep camis's limits and not what guards the accounts, which camis's
  // safeguards then register: an action once limited is another function by the second call.
  it("count a turn once, though another file has wrapped the action since the first call", async () => {
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "4");
    vi.stubEnv("CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR", "4");
    const call = server((controllers, strapi) => {
      for (const uid of ["plugin::users-permissions.auth", "plugin::users-permissions.user"])
        controllers.extend(uid, (controller) => {
          const guarded: Row = {};
          for (const name in controller)
            guarded[name] = (ctx: Context) => (controller[name] as (ctx: Context) => unknown)(ctx);
          return guarded;
        });
      limitAccounts(strapi);
    });
    const signIn = () => call("callback", body({ identifier: "ada", password: "x" }));
    const destroyMe = () => call("destroyMe", { state: { user: { id: 1 } } });
    for (const ask of [signIn, destroyMe]) {
      for (let i = 0; i < 4; i += 1) expect((await ask()).sent).toBeUndefined();
      expect((await ask()).sent).toEqual(refused);
    }
  });

  it("leave a controller its other actions, on its prototype or not", async () => {
    const call = server();
    await call("find");
    await call("destroyMe");
    expect(ran).toEqual(["find", "destroyMe"]);
  });

  // At each boot users-permissions deletes the permissions of the actions no controller has as its own.
  it("leave every action the controller's own", () => {
    const uid = "plugin::users-permissions.auth";
    const actions = { callback: action("callback"), connect: action("connect") };
    const controllers = registry(
      { [uid]: () => actions, "plugin::users-permissions.user": {} },
      () => strapi,
    );
    const strapi = { get: () => controllers, db: { query: () => users } };
    limitAccounts(strapi);
    expect(Object.keys(controllers.get(uid)).sort()).toEqual(["callback", "connect"]);
  });

  it("skip a mail over its recipient's bound and answer as if it was sent", async () => {
    vi.stubEnv("CAMIS_ACCOUNT_MAIL_PER_HOUR", "1");
    const call = server();
    await call("forgotPassword", body({ email: "ada@example.test" }));
    // One bound for each kind of mail.
    await call("sendEmailConfirmation", body({ email: "ada@example.test" }));
    expect(ran).toEqual(["forgotPassword", "sendEmailConfirmation"]);
    const reset = await call("forgotPassword", body({ email: "ADA@example.test" }));
    expect(reset.sent).toEqual({ ok: true });
    const confirmation = await call("sendEmailConfirmation", body({ email: "ADA@example.test" }));
    expect(confirmation.sent).toEqual({ email: "ADA@example.test", sent: true });
    expect(ran).toHaveLength(2);
    await call("forgotPassword", body({}));
    expect(ran).toHaveLength(3);
  });

  it.each([
    "ada\u200b@example.test",
    "ada\u0001@example.test",
    "ada@example.test\u0000",
    "a\u00adda@example.test",
    "Strasse\u200d",
    "stra\u00dfe",
  ])("ask for no account by a name counted apart from its own: %j", async (written) => {
    accounts = [{ id: 1, provider: "local", username: "Strasse", email: "ada@example.test" }];
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "1");
    vi.stubEnv("CAMIS_ACCOUNT_MAIL_PER_HOUR", "1");
    const call = server();
    const sent = body({ identifier: written, password: "x" });
    const { request } = await call("callback", sent);
    // Strapi answers it as it does a name no account has, having looked for one.
    expect(ran).toEqual(["callback"]);
    expect(await users.findOne({ where: { username: asked[0], email: asked[0] } })).toBeNull();
    expect(request.body).toEqual({ identifier: written, password: "x" });
    // The same name with no account of its own is left as it is.
    accounts = [];
    await call("callback", body({ identifier: `${written}2`, password: "x" }));
    expect(asked[1]).toBe(`${written}2`);
  });

  it("find the account by its name in another case, width or accent, and with spaces after", async () => {
    accounts = [{ id: 1, provider: "local", username: "Élodie", email: "ada@example.test" }];
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "9");
    const call = server();
    const names = ["elodie", "ÉLODIE", "\uff45lodie", "ADA@example.test", "Élodie  "];
    for (const identifier of names) await call("callback", body({ identifier, password: "x" }));
    expect(asked).toEqual(names);
  });

  it("mail no account by an address counted apart from its own", async () => {
    accounts = [{ id: 1, provider: "local", username: "ada", email: "ada@example.test" }];
    vi.stubEnv("CAMIS_ACCOUNT_MAIL_PER_HOUR", "1");
    const call = server();
    const written = "ada\u200b@example.test";
    const reset = await call("forgotPassword", body({ email: written }));
    const confirmation = await call("sendEmailConfirmation", body({ email: written }));
    expect(reset.sent).toEqual({ ok: true });
    expect(confirmation.sent).toEqual({ email: written, sent: true });
    // Asked all the same, so an address Strapi refuses is refused.
    expect(ran).toEqual(["forgotPassword", "sendEmailConfirmation"]);
    for (const email of asked) expect(await users.findOne({ where: { email } })).toBeNull();
    await call("forgotPassword", body({ email: "ADA@example.test" }));
    expect(asked[2]).toBe("ADA@example.test");
  });

  it("keep of a name a digest of one size, however long it is or folds to", async () => {
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "1");
    const call = server();
    const kept = vi.spyOn(Map.prototype, "set");
    const signIn = (identifier: string) => call("callback", body({ identifier, password: "x" }));
    // U+FDFA is one character and eighteen once folded.
    const names = ["\ufdfa".repeat(255), "x".repeat(5_000_000), `${"x".repeat(5_000_000)}y`];
    for (const name of names) await signIn(name);
    const keys = kept.mock.calls.map(([key]) => key).filter((key) => typeof key === "string");
    kept.mockRestore();
    expect(new Set(keys).size).toBeGreaterThanOrEqual(3);
    for (const key of keys) expect(String(key).length).toBeLessThanOrEqual(64);
    expect(ran).toHaveLength(3);
    for (const name of names) expect((await signIn(name)).sent).toEqual(refused);
  });

  it("keep the names asked most when more come than they hold", async () => {
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "2");
    const call = server();
    const signIn = (identifier: string) => call("callback", body({ identifier, password: "x" }));
    for (let i = 0; i < 2; i += 1) await signIn("ada");
    for (let i = 0; i < 150_000; i += 1) await signIn(`name${i}`);
    expect((await signIn("ada")).sent).toEqual(refused);
  });

  it("hold no more names than their bound, letting the oldest go", async () => {
    vi.stubEnv("CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", "1");
    const call = server();
    const signIn = (identifier: string) => call("callback", body({ identifier, password: "x" }));
    await signIn("first");
    for (let i = 0; i < 100_000; i += 1) await signIn(`name${i}`);
    expect((await signIn("name99999")).sent).toEqual(refused);
    expect((await signIn("first")).sent).toBeUndefined();
  });
});
