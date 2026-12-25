// The limits per account (issue #159), copied into each generated project as
// src/accounts/limits.ts. users-permissions limits what one caller address asks; a caller with many
// addresses gets as many turns at one account. These count per account, whoever asks, over an hour,
// and are off until their variable is set, since whoever knows an account's name can use its turns
// up. A name no account has is counted like any other, so a refusal tells nothing of it.
//
// They count in this process's memory, as users-permissions' own limit does: each instance of the
// server has counts of its own, and a restart begins them afresh.

import { errors } from "@strapi/utils";

const HOUR = 3_600_000;

/** The names one limit remembers: past it the oldest goes, so names alone cannot fill the memory. */
const MAX_COUNTED = 100_000;

/** Longer than any name an account has: users-permissions' columns hold 255 characters. */
const MAX_NAME_LENGTH = 256;

interface Context {
  request: { body?: unknown };
  params: { provider?: unknown };
  state: { user?: { id?: unknown } };
  set(name: string, value: string): unknown;
  send(body: unknown): unknown;
}

type Action = (this: unknown, ctx: Context, ...rest: unknown[]) => Promise<unknown>;

/** A limit's turns an hour: a whole number in ASCII digits, undefined for one that is off. */
const setting = (name: string): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
};

/** Counts turns by name; answers the seconds to wait once `max` are taken, undefined before. */
type Counter = (name: string, max: number) => number | undefined;

const counter = (): Counter => {
  const counts = new Map<string, { taken: number; until: number }>();
  return (name, max) => {
    const now = Date.now();
    let count = counts.get(name);
    if (count === undefined || count.until <= now) {
      counts.delete(name);
      // In the order they began, so the first is the oldest.
      if (counts.size >= MAX_COUNTED) counts.delete(counts.keys().next().value!);
      counts.set(name, (count = { taken: 0, until: now + HOUR }));
    }
    count.taken += 1;
    return count.taken > max ? Math.ceil((count.until - now) / 1000) : undefined;
  };
};

/** The name without the case, width and accents a database's collation may ignore. */
const folded = (name: string): string =>
  name
    .slice(0, MAX_NAME_LENGTH)
    .trim()
    .normalize("NFKD")
    .replace(/\p{Mn}+/gu, "")
    .toLowerCase();

const field = (ctx: Context, name: "identifier" | "email"): string | undefined => {
  const value = (ctx.request.body as Record<string, unknown> | null | undefined)?.[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** An action that takes a turn of `name`'s, refused as users-permissions' own limit refuses. */
const limited = (
  action: Action,
  take: Counter,
  variable: string,
  name: (ctx: Context) => string | undefined,
): Action =>
  async function (this: unknown, ctx, ...rest) {
    const max = setting(variable);
    const counted = max === undefined || max === 0 ? undefined : name(ctx);
    const wait = counted === undefined ? undefined : take(counted, max!);
    if (wait !== undefined) {
      ctx.set("Retry-After", String(wait));
      throw new errors.RateLimitError();
    }
    return action.call(this, ctx, ...rest);
  };

/** An action that mails the address its body gives; over the bound it answers and mails nothing. */
const mailing = (action: Action, answer: (email: string) => unknown): Action => {
  const take = counter();
  return async function (this: unknown, ctx, ...rest) {
    const max = setting("CAMIS_ACCOUNT_MAIL_PER_HOUR");
    const email = max === undefined ? undefined : field(ctx, "email");
    if (email !== undefined && take(folded(email), Math.max(1, max!)) !== undefined)
      return ctx.send(answer(email));
    return action.call(this, ctx, ...rest);
  };
};

type Controller = Record<string, unknown>;

/** The part of Strapi the limits reach. */
export interface LimitsStrapi {
  get(name: "controllers"): { extend(uid: string, wrap: (current: Controller) => object): unknown };
}

/** The actions already limited, so that a second call limits only what was not there before. */
const limitedActions = new WeakSet<object>();

const wrapped = (controller: Controller, wraps: Record<string, (action: Action) => Action>) => {
  // Extended, not copied: an action another file added to it leaves the rest on its prototype.
  const result = Object.create(controller) as Controller;
  for (const [name, wrap] of Object.entries(wraps)) {
    const action = result[name];
    if (typeof action !== "function" || limitedActions.has(action)) continue;
    const limit = wrap(action as Action);
    limitedActions.add(limit);
    result[name] = limit;
  }
  return result;
};

/** The counts of each server: one of each kind, whichever file asked for the limits. */
const countersOf = new WeakMap<object, { signIns: Counter; passwords: Counter }>();

/** Wraps, from a register, what takes a password and what sends mail. */
export const limitAccounts = (strapi: LimitsStrapi): void => {
  const counters = countersOf.get(strapi) ?? { signIns: counter(), passwords: counter() };
  countersOf.set(strapi, counters);
  const takesPassword = (action: Action): Action =>
    limited(action, counters.passwords, "CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR", ({ state }) =>
      state.user?.id === undefined ? undefined : String(state.user.id),
    );
  const controllers = strapi.get("controllers");
  controllers.extend("plugin::users-permissions.auth", (auth) =>
    wrapped(auth, {
      callback: (action) =>
        limited(action, counters.signIns, "CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR", (ctx) => {
          // A provider's callback brings no password.
          if ((ctx.params.provider ?? "local") !== "local") return undefined;
          const identifier = field(ctx, "identifier");
          return identifier === undefined ? undefined : folded(identifier);
        }),
      changePassword: takesPassword,
      forgotPassword: (action) => mailing(action, () => ({ ok: true })),
      sendEmailConfirmation: (action) => mailing(action, (email) => ({ email, sent: true })),
    }),
  );
  // Account deletion's, where the project has it.
  controllers.extend("plugin::users-permissions.user", (user) =>
    wrapped(user, { destroyMe: takesPassword }),
  );
};
