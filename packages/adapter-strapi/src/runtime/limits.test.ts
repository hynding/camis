import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { limitAccounts } from "./limits";
import { registry, withAction } from "./__fixtures__/registry";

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
const action = (name: string) => async (): Promise<void> => void ran.push(name);
/** The controllers of a server that has just started: each has counts of its own. */
const server = (): ((name: string, sent?: Partial<Context>) => Promise<Context>) => {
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
  const strapi = { get: () => controllers };
  limitAccounts(strapi);
  // Account deletion registered since, as camis does for a protected copy of the extension that
  // lacks it: the second call limits it, and counts nothing else twice.
  controllers.extend("plugin::users-permissions.user", (user) =>
    withAction(user, { destroyMe: action("destroyMe") }),
  );
  limitAccounts(strapi);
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

  it("leave a controller its other actions, on its prototype or not", async () => {
    const call = server();
    await call("find");
    await call("destroyMe");
    expect(ran).toEqual(["find", "destroyMe"]);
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
