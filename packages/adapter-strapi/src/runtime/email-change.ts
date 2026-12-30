// An account's change of address on Strapi (issue #162), copied into a project whose IR states
// accounts.emailChange as src/accounts/email-change.ts, behind its three endpoints' controllers.
//
// The account asks with its password and a new address, which is mailed a link holding a random
// code; the change waits as an EmailChange with the code's SHA-256 alone. Opening the link and
// posting its code changes the address, which ends every session as any change of credentials does
// (./accounts), and the old address is told. Whether another account has the new address is in no
// answer: it is mailed a notice in place of the link.
//
// A waiting change goes with the credentials it was asked with. They have a stamp, renewed with each
// change of either: a lifecycle on the stamps deletes the account's row in the same transaction. The
// row holds the account and the stamp too, by their hash, since Strapi runs no lifecycles while a
// data transfer is open, and accounts that never changed theirs have the same stamp, none: a row
// made another account's changes nothing. The server alone writes a row. What asks, resends or confirms holds the account's row, as a change of credentials does.
//
// Strapi has no unique index on the address of its users. Confirmations of one address therefore
// lock every change waiting for it, whichever process they are in, before each checks once more
// whether an account has it. An account registering with it at that moment is not held off, as two
// registering at once are not.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { errors } from "@strapi/utils";
import {
  CONFLICTS,
  holding,
  inTransaction,
  refuseEnded,
  STAMPS_MODEL,
  type AccountsStrapi,
} from "./accounts";
import { storedAddress } from "./addresses";
import { counter, keyOf, setting, type Counter } from "./limits";

const USER_UID = "plugin::users-permissions.user";
const CHANGE_UID = "api::email-change.email-change";

const URL_VARIABLE = "CAMIS_EMAIL_CHANGE_URL";
const PER_HOUR = 5;
const MINUTE = 60_000;

/** 32 random bytes in base64url. */
const CODE = /^[A-Za-z0-9_-]{43}$/;
/** What a password may measure: bcrypt reads 72 bytes, and none is hashed for more than this. */
const MAX_PASSWORD_BYTES = 4096;

const NOT_AN_ADDRESS =
  "email must be a valid email in ASCII, an international domain in its xn-- form";

type Row = Record<string, unknown>;

interface MailText {
  subject: string;
  text: string;
}

/** The project's settings: src/accounts/email-change.json, from its IR. */
export interface EmailChangeSettings {
  minutes: number;
  mails: { link: MailText; taken: MailText; asked: MailText; changed: MailText };
}

interface Query {
  findOne(params: { where: Row; populate?: Row }): Promise<Row | null>;
  findMany(params: { where: Row; orderBy?: Row; limit?: number }): Promise<Row[]>;
  create(params: { data: Row }): Promise<Row>;
  update(params: { where: Row; data: Row }): Promise<unknown>;
  deleteMany(params: { where: Row }): Promise<{ count: number }>;
}

/** A knex query, as far as the check of an address in use goes. */
interface Lookup {
  transacting(trx: unknown): Lookup;
  whereRaw(sql: string, bindings: unknown[]): Lookup;
  whereNot(column: string, value: unknown): Lookup;
  count(columns: { found: string }): PromiseLike<{ found: unknown }[]>;
}

interface Cron {
  add(tasks: Record<string, { task(): Promise<void>; options: { rule: string } }>): unknown;
}

/** The parts of Strapi a change of address reaches, beside those the accounts' sessions do. */
export interface EmailChangeStrapi extends Omit<AccountsStrapi, "db" | "get" | "log"> {
  get: AccountsStrapi["get"] & ((name: "cron") => Cron);
  db: Omit<AccountsStrapi["db"], "query" | "transaction"> & {
    query(uid: string): Query & ReturnType<AccountsStrapi["db"]["query"]>;
    transaction<T>(
      work: (scope: {
        trx: { raw(sql: string): PromiseLike<unknown> };
        onCommit(work: () => unknown): void;
      }) => Promise<T>,
    ): Promise<T>;
    getConnection(tableName: string): Lookup;
    metadata: { get(uid: string): { tableName: string } };
  };
  eventHub: { emit(event: string, ...rest: unknown[]): Promise<unknown> };
  plugin(name: "users-permissions"): {
    service(name: "user"): { validatePassword(password: string, hash: string): Promise<boolean> };
  };
  plugin(name: "email"): {
    service(name: "email"): { send(mail: MailText & { to: string }): Promise<unknown> };
  };
  log: { warn(message: string): unknown; error(message: string): unknown };
}

export interface EmailChangeContext {
  state: { user?: { id?: unknown } | null };
  request: { body?: unknown };
  status: number;
  body: unknown;
  set(name: string, value: string): unknown;
}

/** An answer that is no error of Strapi's own making: thrown by a handler, sent as it is. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly kind: string,
    message: string,
    readonly details: Row = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

const onEmail = (message: string): Refusal =>
  new Refusal(400, "ValidationError", message, {
    errors: [{ path: ["email"], message, name: "ValidationError" }],
  });
const forbidden = (): Refusal => new Refusal(403, "ForbiddenError", "Forbidden");
const wrongPassword = (): Refusal =>
  new Refusal(400, "ValidationError", "The provided current password is invalid");
const nothingWaits = (): Refusal =>
  new Refusal(404, "NotFoundError", "No change of address is waiting");
const refusedCode = (): Refusal =>
  new Refusal(400, "ValidationError", "This link is not valid, or has expired");

/** Something of the server's that failed, answered 503: `why` is logged, so it holds no value. */
class Unavailable extends Error {}

const nameOf = (error: unknown): string =>
  error instanceof Error ? error.constructor.name : typeof error;

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The credentials a change was asked with: the account, and the stamp it had. */
const askedWith = (account: unknown, stamp: string | null): string =>
  sha256(`${String(account)}:${stamp ?? ""}`);

const same = (left: unknown, right: string): boolean => {
  const [a, b] = [Buffer.from(String(left)), Buffer.from(right)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const ATTEMPTS = 8;
const PAUSE = 20;

/** Whether a database undid the work because another transaction was first. */
const conflicted = (error: unknown): boolean =>
  CONFLICTS.includes((error as { code?: unknown }).code) ||
  // As ./accounts answers one it met.
  (error instanceof errors.ApplicationError && error.message.endsWith(": try again"));

/**
 * Work in a transaction of its own, begun again where the database undid it for another's: MySQL
 * does for two accounts at once, whose first stamps go into one gap.
 */
const again = async <T>(work: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1)
    try {
      return await work();
    } catch (error) {
      if (attempt === ATTEMPTS || !conflicted(error)) throw error;
      // Not all at the same moment again.
      const pause = Math.random() * PAUSE * attempt;
      await new Promise((done) => setTimeout(done, pause));
    }
};

/** Work whose refusal over a lock says to try again, as ./accounts words it. */
const orTryAgain = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    const { code } = error as { code?: unknown };
    if (!CONFLICTS.includes(code)) throw error;
    // Its code stays, by which a delete that can begins again.
    throw Object.assign(
      new errors.ApplicationError("The account was changed at the same time: try again"),
      { code },
    );
  }
};

/** The hosts a plain http link may name: this machine, where no one reads it on its way. */
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

const parsedUrl = (url: string): URL | undefined => {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
};

/** The page a link opens: https, or http on this machine, with nothing after its path. */
const linkBase = (): URL => {
  const parsed = parsedUrl(process.env[URL_VARIABLE] ?? "");
  if (parsed !== undefined && !/[?#\s]/.test(process.env[URL_VARIABLE]!)) {
    const { protocol, hostname, username, password } = parsed;
    const carried = protocol === "https:" || (protocol === "http:" && LOOPBACK.includes(hostname));
    if (carried && hostname !== "" && username === "" && password === "") return parsed;
  }
  throw new Unavailable(
    `${URL_VARIABLE} is not an https address (or http on this machine) without a query or fragment`,
  );
};

/** The text with each {{name}} in place, in one pass: a value holding braces is left as it is. */
const filled = (text: string, values: Record<string, string>): string =>
  text.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => values[name] ?? whole);

const accountOf = (ctx: EmailChangeContext): unknown => {
  const id = ctx.state.user?.id;
  // A guest, or an API token, which is no account's.
  if (id === undefined || id === null) throw forbidden();
  return id;
};

const bodyOf = (ctx: EmailChangeContext): Row => (ctx.request.body ?? {}) as Row;

/** The rows a sweep reads at once, and the most one ask clears away. */
const SWEPT = 100;

/**
 * Deletes changes that have expired, and those of no account: an account removed as it asks may
 * leave one. Of those after the id `after`, and answers the last it saw, or undefined once there
 * are no more. Outside any transaction, and one at a time, so that it waits for no two rows at
 * once; one that fails is the next sweep's. By their ids, as no change is given a new expiry: an
 * account that asks again has a new one.
 */
const swept = async (strapi: EmailChangeStrapi, after = 0): Promise<number | undefined> => {
  const changes = strapi.db.query(CHANGE_UID);
  const failed: unknown[] = [];
  let last: number | undefined;
  try {
    const dead = await changes.findMany({
      where: {
        id: { $gt: after },
        $or: [{ expiresAt: { $lt: new Date() } }, { owner: { id: { $null: true } } }],
      },
      orderBy: { id: "asc" },
      limit: SWEPT,
    });
    for (const { id } of dead) {
      last = Number(id);
      await changes.deleteMany({ where: { id } }).catch((error: unknown) => failed.push(error));
    }
  } catch (error) {
    failed.push(error);
  }
  if (failed.length > 0)
    strapi.log.warn(
      `camis: changes of address that are over were not deleted (${nameOf(failed.at(-1))})`,
    );
  return last;
};

/** Each day, at a minute few other tasks begin at. */
const DAILY = "41 3 * * *";

/**
 * Gives Strapi's cron the daily sweep of every change that is over, as Strapi gives it its own
 * daily tasks: not as one of `cron.tasks` in the project's config/server, which run only where the
 * project turned them on, and which it may have written itself. A failure is logged, and stops no
 * other task.
 */
const sweepDaily = (strapi: EmailChangeStrapi): void => {
  const task = async (): Promise<void> => {
    let last: number | undefined = 0;
    while (last !== undefined) last = await swept(strapi, last);
  };
  strapi.get("cron").add({ camisEmailChangeSweep: { task, options: { rule: DAILY } } });
};

type Handler = (ctx: EmailChangeContext) => Promise<Row>;

const handlers = (strapi: EmailChangeStrapi, settings: EmailChangeSettings, turns: Turns) => {
  const accounts = strapi as unknown as AccountsStrapi;
  const changes = () => strapi.db.query(CHANGE_UID);

  const countTurn = (account: unknown): void => {
    const wait = turns.asks(String(account), setting("CAMIS_EMAIL_CHANGE_PER_HOUR") ?? PER_HOUR);
    if (wait === undefined) return;
    throw new Refusal(
      429,
      "RateLimitError",
      "Too many requests, please try again later.",
      {},
      { "Retry-After": String(wait) },
    );
  };

  /** Whether a mail may go to the address now, whoever asks, where the project bounds them. */
  const mailable = (address: string): boolean => {
    const max = setting("CAMIS_ACCOUNT_MAIL_PER_HOUR");
    return max === undefined || turns.mails(keyOf(address), Math.max(1, max)) === undefined;
  };

  /**
   * Whether another account signs in by the address, as its own or as its username. Compared in
   * SQL of its own: Strapi's $eqi is a LIKE, to which % and _, which an address may hold, are any.
   * Counted, so that every account is read whatever is found: no index serves the comparison, and
   * a query that ends at the first match would tell an address in use by its time.
   */
  const inUse = (address: string, account: unknown): Promise<boolean> =>
    strapi.db.transaction(async ({ trx }) => {
      const [row] = await strapi.db
        .getConnection(strapi.db.metadata.get(USER_UID).tableName)
        .transacting(trx)
        .whereRaw("(lower(email) = ? or lower(username) = ?)", [address, address])
        .whereNot("id", account)
        .count({ found: "*" });
      return Number(row!.found) > 0;
    });

  const send = async (
    to: string,
    kind: keyof EmailChangeSettings["mails"],
    values: Record<string, string>,
  ): Promise<void> => {
    const { subject, text } = settings.mails[kind];
    await strapi
      .plugin("email")
      .service("email")
      .send({ to, subject: filled(subject, values), text: filled(text, values) });
  };

  /**
   * Tells the account's old address, where it can be told: a mailbox that refuses the notice is one
   * its owner reads no longer, and keeps no account to itself. Were the change refused, the
   * account would stay with whoever is given that mailbox next. The notice proves nothing: the
   * password, the session and the code do.
   */
  const tell = async (
    old: string,
    kind: "asked" | "changed",
    values: () => Record<string, string>,
  ): Promise<void> => {
    try {
      await send(old, kind, values());
    } catch (error) {
      strapi.log.error(
        `camis: the notice of a change of address could not be sent (${nameOf(error)})`,
      );
    }
  };

  /** Not expired, and asked for by the account with the credentials it still has. */
  const waits = (change: Row | null, account: unknown, stamp: string | null): change is Row =>
    change !== null &&
    new Date(change.expiresAt as string).getTime() > Date.now() &&
    same(change.accountStamp, askedWith(account, stamp));

  /**
   * Keeps a change of the account's address in place of the one before, and mails its code; to
   * the address `wanted` names, or once more to that of the change that waits.
   */
  const issue = async (account: unknown, wanted?: string): Promise<Row> => {
    const link = linkBase();
    const email =
      wanted ?? (await changes().findOne({ where: { owner: account } }))?.newEmail?.toString();
    if (email === undefined) throw nothingWaits();
    // Before the account's row is held, as it reads every account. One that takes the address
    // after this is met as the code is confirmed.
    const taken = await inUse(email, account);
    const code = randomBytes(32).toString("base64url");
    // One turn, however often the work below is begun.
    let mailed: boolean | undefined;
    const kept = await again(() =>
      holding(accounts, account, async (user, stamp) => {
        if (user === undefined) throw forbidden();
        // The session that let the request in, and with it the password checked, may be over.
        refuseEnded(accounts, account, stamp);
        const waiting = await changes().findOne({ where: { owner: account } });
        const before = waits(waiting, account, stamp) ? waiting : undefined;
        // Cancelled, confirmed or replaced since it was looked up.
        if (wanted === undefined && before?.newEmail !== email) throw nothingWaits();
        mailed ??= mailable(email);
        const found = { mailed, old: String(user.email) };
        // No mail will hold another code, so the one mailed stays good.
        if (!mailed && before?.newEmail === email)
          return { ...found, id: undefined, expiresAt: new Date(before.expiresAt as string) };
        const expiresAt = new Date(Date.now() + settings.minutes * MINUTE);
        // By its id: a filter by the owner locks other accounts' links on MySQL.
        if (waiting !== null) await changes().deleteMany({ where: { id: waiting.id } });
        const { id } = await changes().create({
          data: {
            owner: account,
            newEmail: email,
            tokenHash: sha256(code),
            accountStamp: askedWith(account, stamp),
            expiresAt,
            // As Strapi's document service sets it on a type without drafts.
            publishedAt: new Date(),
          },
        });
        return { ...found, id, expiresAt };
      }),
    );
    const values = {
      site: link.host,
      url: `${process.env[URL_VARIABLE]}?code=${code}`,
      minutes: String(settings.minutes),
    };
    try {
      // The code leaves this request in the link alone, and only to an address no account has.
      if (kept.mailed)
        await (taken ? send(email, "taken", { site: values.site }) : send(email, "link", values));
    } catch (error) {
      if (kept.id !== undefined) await changes().deleteMany({ where: { id: kept.id } });
      throw new Unavailable(`the mail could not be sent (${nameOf(error)})`);
    }
    if (wanted !== undefined)
      await tell(kept.old, "asked", () => ({
        site: values.site,
        minutes: values.minutes,
        newEmail: email,
      }));
    await swept(strapi);
    return { email, expiresAt: kept.expiresAt.toISOString() };
  };

  const request: Handler = async (ctx) => {
    const account = accountOf(ctx);
    const { email, password } = bodyOf(ctx);
    const address = storedAddress(email);
    if (address === undefined) throw onEmail(NOT_AN_ADDRESS);
    // Counted from here: whatever checks the password, or mails.
    countTurn(account);
    const user = await strapi.db.query(USER_UID).findOne({ where: { id: account } });
    if (
      typeof password !== "string" ||
      password === "" ||
      Buffer.byteLength(password) > MAX_PASSWORD_BYTES ||
      // An account made by a sign-in provider has none.
      typeof user?.password !== "string" ||
      !(await strapi
        .plugin("users-permissions")
        .service("user")
        .validatePassword(password, user.password))
    )
      throw wrongPassword();
    if (address === String(user.email).toLowerCase())
      throw onEmail("email is the account's address already");
    return issue(account, address);
  };

  const resend: Handler = async (ctx) => {
    const account = accountOf(ctx);
    countTurn(account);
    return issue(account);
  };

  /** Changes the address a code was mailed to, or answers undefined for a code that changes none. */
  const change = async (hash: string): Promise<{ old: string; email: string } | undefined> => {
    const mailed = await changes().findOne({
      where: { tokenHash: hash },
      populate: { owner: { select: ["id"] } },
    });
    const account = (mailed?.owner as Row | null | undefined)?.id;
    if (mailed === null || account === undefined) return undefined;
    const email = String(mailed.newEmail);
    // One asked for since is confirmed by a request that finds this one, or its address in use.
    const alike = await changes().findMany({ where: { newEmail: email } });
    // Joined by holding(), which on MySQL then reads by locks alone. So the first plain read there,
    // which every later one agrees with, comes once the locks are had.
    return again(() =>
      inTransaction(accounts, () =>
        holding(accounts, account, async (held, stamp) => {
          if (strapi.db.dialect.client !== "sqlite")
            await strapi.db
              .queryBuilder(CHANGE_UID)
              .select(["id"])
              .where({ id: { $in: alike.map(({ id }) => id) } })
              .forUpdate()
              .execute();
          const waiting = await changes().findOne({ where: { id: mailed.id } });
          const user = await strapi.db.query(USER_UID).findOne({ where: { id: account } });
          // The lookup was by the hash, which no caller chooses; compared as a secret all the same.
          if (held === undefined || user === null || !same(waiting?.tokenHash, hash))
            return undefined;
          const good = waits(waiting, account, stamp) && user.blocked !== true;
          const taken = good && (await inUse(email, account));
          // It works once, and a code refused here never will.
          await changes().deleteMany({ where: { id: mailed.id } });
          if (!good || taken) return undefined;
          const old = String(user.email);
          // A username that is the old address would go on signing in as it.
          const named = String(user.username).toLowerCase() === old.toLowerCase();
          await strapi.db.query(USER_UID).update({
            where: { id: account },
            data: { email, confirmed: true, ...(named ? { username: email } : {}) },
          });
          return { old, email };
        }),
      ),
    );
  };

  const confirm: Handler = async (ctx) => {
    const { token } = bodyOf(ctx);
    const changed =
      typeof token === "string" && CODE.test(token) ? await change(sha256(token)) : undefined;
    if (changed === undefined) throw refusedCode();
    await tell(changed.old, "changed", () => ({
      site: linkBase().host,
      newEmail: changed.email,
    }));
    return { email: changed.email };
  };

  return { request, resend, confirm };
};

/** Each account's turns, and the mails to each address: a server has one of each. */
interface Turns {
  asks: Counter;
  mails: Counter;
}
const turnsOf = new WeakMap<object, Turns>();

/** Answers with what the handler gives, or with why it refuses; never for a cache to keep. */
const answering =
  (strapi: EmailChangeStrapi, handler: Handler) =>
  async (ctx: EmailChangeContext): Promise<void> => {
    ctx.set("Cache-Control", "no-store");
    const refuse = ({ status, kind, message, details, headers }: Refusal): void => {
      for (const [name, value] of Object.entries(headers)) ctx.set(name, value);
      ctx.status = status;
      ctx.body = { data: null, error: { status, name: kind, message, details } };
    };
    try {
      const data = await handler(ctx);
      ctx.status = 200;
      ctx.body = { data };
    } catch (error) {
      if (error instanceof Refusal) return refuse(error);
      // An ended session's 401, another write of the account at that moment, a project's hook.
      if (error instanceof errors.ApplicationError) throw error;
      // The reason alone: an error's own message may hold the address.
      const why = error instanceof Unavailable ? error.message : `it failed (${nameOf(error)})`;
      strapi.log.error(`camis: a change of address was answered 503: ${why}`);
      refuse(new Refusal(503, "ServiceUnavailableError", "Service Unavailable"));
    }
  };

/** The three endpoints' handlers on a server. */
export const emailChanges = (strapi: EmailChangeStrapi, settings: EmailChangeSettings) => {
  const turns = turnsOf.get(strapi) ?? { asks: counter(), mails: counter() };
  turnsOf.set(strapi, turns);
  const { request, resend, confirm } = handlers(strapi, settings, turns);
  return {
    request: answering(strapi, request),
    resend: answering(strapi, resend),
    confirm: answering(strapi, confirm),
  };
};

/** The Strapi instances whose waiting changes are watched already. */
const watched = new WeakSet<object>();

/** What the document service writes an entry by: the Content Manager, its MCP tools, a hook. */
const WRITES = ["create", "update", "clone", "publish", "unpublish", "discardDraft"];

/**
 * A waiting change is the server's to write, no administrator's: one that names another account its
 * owner would change that account's address. The roles the admin seeds are not given the type, which
 * lists people's new addresses, as Strapi does not give them its users.
 */
const guardWrites = (strapi: EmailChangeStrapi): void => {
  strapi.documents.use(async ({ uid, action }, next) => {
    if (uid === CHANGE_UID && WRITES.includes(action))
      throw new errors.ForbiddenError("A change of address is written by the server alone");
    return uid === USER_UID && action === "delete" ? orTryAgain(async () => next()) : next();
  });
  strapi.get("services").extend("admin::content-type", (service) => {
    const permissions = service.getPermissionsWithNestedFields as (
      actions: unknown,
      options?: { restrictedSubjects?: string[] },
    ) => unknown;
    return {
      ...service,
      getPermissionsWithNestedFields: (...[actions, options]: Parameters<typeof permissions>) => {
        const kept = options?.restrictedSubjects ?? [];
        return permissions(
          actions,
          kept.includes(USER_UID)
            ? { ...options, restrictedSubjects: [...kept, CHANGE_UID] }
            : options,
        );
      },
    };
  });
};

/** What Strapi tells of a change, to webhooks and others, is without the address nobody has proved. */
const guardEvents = ({ eventHub }: EmailChangeStrapi): void => {
  const emit = eventHub.emit.bind(eventHub);
  eventHub.emit = (event, ...rest) => {
    const [info, ...others] = rest as [{ uid?: unknown; entry?: Row } | undefined];
    if (info?.uid !== CHANGE_UID || info.entry === undefined) return emit(event, ...rest);
    const entry = { ...info.entry };
    delete entry.newEmail;
    return emit(event, { ...info, entry }, ...others);
  };
};

/** Ends, from a register, an account's waiting change with its credentials and with the account. */
export const guardEmailChanges = (strapi: EmailChangeStrapi): void => {
  if (watched.has(strapi)) return;
  watched.add(strapi);
  guardWrites(strapi);
  guardEvents(strapi);
  sweepDaily(strapi);
  const forget = async (owner: unknown): Promise<void> => {
    await strapi.db.query(CHANGE_UID).deleteMany({ where: { owner } });
  };
  strapi.db.lifecycles.subscribe({
    models: [STAMPS_MODEL.uid],
    afterCreate: ({ params }: { params: { data: Row } }) => forget(params.data.account),
    afterUpdateMany: async (event: { params: { where: Row }; result: { count: number } }) => {
      // None renewed, as when MySQL has undone the transaction: nothing would undo the delete.
      if (event.result.count > 0) await forget(event.params.where.account);
    },
  });
  /** The accounts held before their changes, in the order a confirmation takes the two. */
  const removing = ({ params }: { params: { where?: Row } }) =>
    orTryAgain(async () => {
      const accounts = () => strapi.db.queryBuilder(USER_UID).select(["id"]);
      const ids = (await accounts().where(params.where).execute()).map(({ id }) => id);
      if (ids.length === 0) return;
      if (strapi.db.inTransaction() && strapi.db.dialect.client !== "sqlite")
        await accounts()
          .where({ id: { $in: ids } })
          .forUpdate()
          .execute();
      await forget({ id: { $in: ids } });
    });
  /** What an account asked meanwhile is left without it, and is seen once the removal is committed. */
  const removed = async (): Promise<void> => {
    if (!strapi.db.inTransaction()) return void (await swept(strapi));
    await strapi.db.transaction(async ({ onCommit }) => onCommit(() => void swept(strapi)));
  };
  strapi.db.lifecycles.subscribe({
    models: [USER_UID],
    beforeDelete: removing,
    beforeDeleteMany: removing,
    afterDelete: removed,
    afterDeleteMany: removed,
  });
};
