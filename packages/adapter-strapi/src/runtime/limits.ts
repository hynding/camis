// The limits per account (issue #159), copied into each generated project as
// src/accounts/limits.ts. users-permissions limits what one caller address asks; a caller with many
// addresses gets as many turns at one account. These count per account, whoever asks, over an hour,
// and are off until their variable is set, since whoever knows an account's name can use its turns
// up. A name no account has is counted like any other, so a refusal tells nothing of it. A database
// may take for an account's a name that is counted apart from it (MySQL ignores control characters,
// and reads ß as ss), which would be fresh turns at the account: such a name finds no account.
//
// They count in this process's memory, as users-permissions' own limit does: each instance of the
// server has counts of its own, and a restart begins them afresh.

import { createHmac, randomBytes } from "node:crypto";
import { errors } from "@strapi/utils";

const USER_UID = "plugin::users-permissions.user";
const HOUR = 3_600_000;

/** The names one limit remembers, so that names alone cannot fill the memory. */
const MAX_COUNTED = 100_000;

/** Far longer than any name an account has: users-permissions' columns hold 255 characters. */
const MAX_FOLDED_LENGTH = 1024;

type Row = Record<string, unknown>;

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

/** Counts turns by key; answers the seconds to wait once `max` are taken, undefined before. */
type Counter = (key: string, max: number) => number | undefined;

/** The turns taken of each key, in the order their hours began. */
type Counts = Map<string, { taken: number; until: number }>;

/**
 * Lets go of those whose hour is over and, where that is not enough, of a hundredth: those that
 * took the fewest turns, the oldest first. So names made up to push an account's count out must
 * each be asked as often as the account was.
 */
const makeRoom = (counts: Counts, now: number): void => {
  for (const [key, { until }] of counts) if (until <= now) counts.delete(key);
  if (counts.size < MAX_COUNTED) return;
  const fewest = [...counts].sort(([, a], [, b]) => a.taken - b.taken);
  for (const [key] of fewest.slice(0, MAX_COUNTED / 100)) counts.delete(key);
};

const counter = (): Counter => {
  const counts: Counts = new Map();
  return (key, max) => {
    const now = Date.now();
    let count = counts.get(key);
    if (count === undefined || count.until <= now) {
      counts.delete(key);
      if (counts.size >= MAX_COUNTED) makeRoom(counts, now);
      counts.set(key, (count = { taken: 0, until: now + HOUR }));
    }
    count.taken += 1;
    return count.taken > max ? Math.ceil((count.until - now) / 1000) : undefined;
  };
};

/** The name without the case, width and accents a database's collation may ignore. */
const folded = (name: string): string =>
  name
    .trim()
    .normalize("NFKD")
    .replace(/\p{Mn}+/gu, "")
    .toLowerCase();

/** This process's own, so that a digest says nothing outside it. */
const DIGEST_KEY = randomBytes(32);

/** What a name is counted by: of one size, however long the name is or folds to. */
const keyOf = (name: string): string =>
  createHmac("sha256", DIGEST_KEY)
    .update(name.length > MAX_FOLDED_LENGTH ? name : folded(name))
    .digest("hex");

type Name = "identifier" | "email";

const field = (ctx: Context, name: Name): string | undefined => {
  const value = (ctx.request.body as Row | null | undefined)?.[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** An action that takes a turn of `key`'s, refused as users-permissions' own limit refuses. */
const limited = (
  action: Action,
  take: Counter,
  variable: string,
  key: (ctx: Context) => string | undefined,
  /** What runs once a turn is taken, where it is not the action itself. */
  counted: Action = action,
): Action =>
  async function (this: unknown, ctx, ...rest) {
    const max = setting(variable);
    const of = max === undefined || max === 0 ? undefined : key(ctx);
    if (of === undefined) return action.call(this, ctx, ...rest);
    const wait = take(of, max!);
    if (wait !== undefined) {
      ctx.set("Retry-After", String(wait));
      throw new errors.RateLimitError();
    }
    return counted.call(this, ctx, ...rest);
  };

/** An account as users-permissions finds one by the name a body gives. */
type Find = (name: string) => Promise<Row | null>;

/** Whether the account a name finds is one it is not counted as. */
const countedApart = async (find: Find, name: string): Promise<boolean> => {
  const account = await find(name);
  if (account === null) return false;
  const key = keyOf(name);
  return ![account.username, account.email].some(
    (stored) => typeof stored === "string" && keyOf(stored) === key,
  );
};

/**
 * An action asked for a name no account has, in place of one counted apart from the account it
 * finds: it answers, and takes as long, as for a name that finds none.
 */
const findingNone = (action: Action, name: Name): Action =>
  async function (this: unknown, ctx, ...rest) {
    const body = ctx.request.body as Row;
    const given = String(body[name]);
    ctx.request.body = { ...body, [name]: `${keyOf(given)}${given}` };
    try {
      return await action.call(this, ctx, ...rest);
    } finally {
      ctx.request.body = body;
    }
  };

/** An action that mails the address its body gives; over the bound it answers and mails nothing. */
const mailing = (action: Action, find: Find, answer: (email: string) => unknown): Action => {
  const take = counter();
  return async function (this: unknown, ctx, ...rest) {
    const max = setting("CAMIS_ACCOUNT_MAIL_PER_HOUR");
    const email = max === undefined ? undefined : field(ctx, "email");
    if (email === undefined) return action.call(this, ctx, ...rest);
    if (take(keyOf(email), Math.max(1, max!)) !== undefined) return ctx.send(answer(email));
    if (!(await countedApart(find, email))) return action.call(this, ctx, ...rest);
    await findingNone(action, "email").call(this, ctx, ...rest);
    return ctx.send(answer(email));
  };
};

type Controller = Record<string, unknown>;

/** The parts of Strapi the limits reach. */
export interface LimitsStrapi {
  db: {
    query(uid: string): { findOne(params: { select: string[]; where: Row }): Promise<Row | null> };
  };
  get(name: "controllers"): { extend(uid: string, wrap: (current: Controller) => object): unknown };
}

/**
 * The controller, to put others in place of its actions. Each action is its own: at a boot
 * users-permissions deletes the permissions of those it finds on no controller, and it does not
 * look at the prototype, where an action another file added leaves the rest.
 */
const extended = (controller: Controller): Controller => {
  const result = Object.create(controller) as Controller;
  for (const name in controller) result[name] = controller[name];
  return result;
};

/** The controller, each action `wraps` names limited, but for those `names` says already are. */
const wrapped = (
  controller: Controller,
  wraps: Record<string, (action: Action) => Action>,
  names: Set<string>,
) => {
  const result = extended(controller);
  for (const [name, wrap] of Object.entries(wraps)) {
    const action = result[name];
    if (typeof action !== "function" || names.has(name)) continue;
    names.add(name);
    result[name] = wrap(action as Action);
  }
  return result;
};

/** The counts of a server, one of each kind, and the actions it limits, whichever file asked. */
interface Limits {
  signIns: Counter;
  passwords: Counter;
  /**
   * By name, so that a second call limits only what was not there before: another file may have
   * put a function of its own around an action since the first.
   */
  limited: Set<string>;
}
const limitsOf = new WeakMap<object, Limits>();

/** Wraps, from a register, what takes a password and what sends mail. */
export const limitAccounts = (strapi: LimitsStrapi): void => {
  const limits: Limits = limitsOf.get(strapi) ?? {
    signIns: counter(),
    passwords: counter(),
    limited: new Set(),
  };
  limitsOf.set(strapi, limits);
  const takesPassword = (action: Action): Action =>
    limited(action, limits.passwords, "CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR", ({ state }) =>
      state.user?.id === undefined ? undefined : String(state.user.id),
    );
  // As users-permissions looks an account up, for a sign-in and for a mail.
  const find = (where: Row): Promise<Row | null> =>
    strapi.db.query(USER_UID).findOne({ select: ["id", "username", "email"], where });
  const byIdentifier: Find = (name) =>
    find({ provider: "local", $or: [{ email: name.toLowerCase() }, { username: name }] });
  const byEmail: Find = (email) => find({ email: email.toLowerCase() });
  const controllers = strapi.get("controllers");
  controllers.extend("plugin::users-permissions.auth", (auth) =>
    wrapped(
      auth,
      {
        callback: (action) =>
          limited(
            action,
            limits.signIns,
            "CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR",
            (ctx) => {
              // A provider's callback brings no password.
              if ((ctx.params.provider || "local") !== "local") return undefined;
              const identifier = field(ctx, "identifier");
              return identifier === undefined ? undefined : keyOf(identifier);
            },
            async function (this: unknown, ctx, ...rest) {
              const apart = await countedApart(byIdentifier, field(ctx, "identifier")!);
              return (apart ? findingNone(action, "identifier") : action).call(this, ctx, ...rest);
            },
          ),
        changePassword: takesPassword,
        forgotPassword: (action) => mailing(action, byEmail, () => ({ ok: true })),
        sendEmailConfirmation: (action) =>
          mailing(action, byEmail, (email) => ({ email, sent: true })),
      },
      limits.limited,
    ),
  );
  // Account deletion's, where the project has it.
  controllers.extend("plugin::users-permissions.user", (user) =>
    wrapped(user, { destroyMe: takesPassword }, limits.limited),
  );
};

/** What a change of address counts by (./email-change.ts), in a project that has one. */
export { counter, keyOf, setting, type Counter };
