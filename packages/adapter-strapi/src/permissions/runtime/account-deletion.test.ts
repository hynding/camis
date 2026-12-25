import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  accountDeletion,
  MAX_BODY_BYTES,
  readBody,
  requiresPassword,
  WRONG_PASSWORD,
} from "./account-deletion";

const NOTE = "api::note.note";
const MEMO = "api::memo.memo";
const OWNED = { [NOTE]: ["owner"], [MEMO]: ["author", "owner"] };

interface Fake {
  log: string[];
  inTransaction: boolean;
  rows: Record<string, { documentId: string; owners: Record<string, number> }[]>;
  users: Record<number, { id: number; username: string; password: string | null }>;
  fail?: string;
}

/** Strapi's surface the controller uses, recording what it does and whether a transaction holds it. */
const fakeStrapi = (fake: Fake) => ({
  db: {
    query: (uid: string) => ({
      findOne: async ({ where }: { where: { id: number } }) => fake.users[where.id] ?? null,
      findMany: async ({ where }: { where: { $or: Record<string, { id: number }>[] } }) => {
        fake.log.push(`find ${uid}${fake.inTransaction ? " (tx)" : ""}`);
        return (fake.rows[uid] ?? []).filter((row) =>
          where.$or.some((clause) =>
            Object.entries(clause).some(([field, { id }]) => row.owners[field] === id),
          ),
        );
      },
    }),
    queryBuilder: () => {
      let account: unknown;
      const query = {
        select: () => query,
        where: ({ id }: { id: unknown }) => {
          account = id;
          return query;
        },
        forUpdate: () => query,
        execute: async () => {
          fake.log.push(`lock user ${String(account)}${fake.inTransaction ? " (tx)" : ""}`);
          return [];
        },
      };
      return query;
    },
    inTransaction: () => fake.inTransaction,
    dialect: { client: "sqlite" },
    transaction: async <T>(
      work: (scope: { trx: { raw(sql: string): Promise<unknown> } }) => Promise<T>,
    ): Promise<T> => {
      fake.inTransaction = true;
      try {
        return await work({ trx: { raw: async () => undefined } });
      } finally {
        fake.inTransaction = false;
      }
    },
  },
  documents: (uid: string) => ({
    delete: async ({ documentId, locale }: { documentId: string; locale: string }) => {
      if (fake.fail === documentId) throw new Error("refused");
      fake.log.push(`delete ${uid} ${documentId} ${locale}${fake.inTransaction ? " (tx)" : ""}`);
    },
  }),
  plugin: () => ({
    service: () => ({
      validatePassword: async (password: string, hash: string) => hash === `hash:${password}`,
      remove: async ({ id }: { id: number }) => {
        fake.log.push(`remove user ${id}${fake.inTransaction ? " (tx)" : ""}`);
        return { ...fake.users[id], password: "hidden" };
      },
    }),
  }),
  sessionManager: () => ({
    invalidateRefreshToken: async (userId: string) => {
      fake.log.push(`sessions ${userId}${fake.inTransaction ? " (tx)" : ""}`);
    },
  }),
  contentAPI: {
    sanitize: {
      output: async (data: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(data).filter(([key]) => key !== "password")),
    },
  },
  getModel: () => ({}),
});

interface Sent {
  status: number;
  body: unknown;
}

const context = (
  user: { id: number } | undefined,
  body?: string,
  type = "application/json",
): { ctx: Parameters<ReturnType<typeof accountDeletion>>[0]; sent: Sent } => {
  const sent: Sent = { status: 0, body: undefined };
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
    headers:
      body === undefined ? {} : { "content-type": type, "content-length": String(body.length) },
  });
  const ctx = {
    state: user === undefined ? {} : { user, auth: {} },
    request: { body: {} },
    req,
    is: (...types: string[]) =>
      types.some((t) => (t === "json" ? type === "application/json" : type.endsWith(t)))
        ? "json"
        : false,
    throw: (status: number, message: string): never => {
      throw Object.assign(new Error(message), { status });
    },
    unauthorized: () => {
      sent.status = 401;
      sent.body = { error: { status: 401, name: "UnauthorizedError" } };
    },
    send: (data: unknown, status = 200) => {
      sent.status = status;
      sent.body = data;
    },
  };
  return { ctx: ctx as never, sent };
};

let fake: Fake;
beforeEach(() => {
  fake = {
    log: [],
    inTransaction: false,
    rows: {
      [NOTE]: [
        { documentId: "n1", owners: { owner: 7 } },
        { documentId: "n1", owners: { owner: 7 } },
        { documentId: "n2", owners: { owner: 8 } },
      ],
      [MEMO]: [
        { documentId: "m1", owners: { author: 7, owner: 8 } },
        { documentId: "m2", owners: { owner: 9 } },
      ],
    },
    users: {
      7: { id: 7, username: "alice", password: "hash:secret" },
      8: { id: 8, username: "bob", password: "hash:other" },
    },
  };
  (globalThis as unknown as { strapi: unknown }).strapi = fakeStrapi(fake);
});
afterEach(() => {
  delete process.env.CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD;
});

const destroyMe = accountDeletion(OWNED);

describe("accountDeletion", () => {
  it("holds the user's row, then deletes every document the user owns and the user, in one transaction", async () => {
    const { ctx, sent } = context({ id: 7 }, JSON.stringify({ password: "secret" }));
    await destroyMe(ctx);
    expect(sent).toEqual({ status: 200, body: { id: 7, username: "alice" } });
    // The user service's remove deletes the sessions, which only one holding the row may.
    expect(fake.log).toEqual([
      "lock user 7 (tx)",
      `find ${NOTE} (tx)`,
      `delete ${NOTE} n1 * (tx)`,
      `find ${MEMO} (tx)`,
      `delete ${MEMO} m1 * (tx)`,
      "remove user 7 (tx)",
    ]);
  });
  it("answers 401 without a session's user (an API token has none), deleting nothing", async () => {
    const { ctx, sent } = context(undefined, JSON.stringify({ password: "secret" }));
    await destroyMe(ctx);
    expect(sent.status).toBe(401);
    expect(fake.log).toEqual([]);
  });
  it.each([
    ["a wrong password", JSON.stringify({ password: "guess" })],
    ["no password", JSON.stringify({})],
    ["a password that is not a string", JSON.stringify({ password: ["secret"] })],
    ["no body", undefined],
    ["a body that is not JSON text", "{"],
  ])("refuses %s as change-password refuses a wrong one, deleting nothing", async (_, body) => {
    const { ctx, sent } = context({ id: 7 }, body);
    await destroyMe(ctx);
    expect(sent).toEqual({
      status: 400,
      body: {
        data: null,
        error: { status: 400, name: "ValidationError", message: WRONG_PASSWORD, details: {} },
      },
    });
    expect(fake.log).toEqual([]);
  });
  it("refuses an account with no password while it is asked", async () => {
    fake.users[7]!.password = null;
    const { ctx, sent } = context({ id: 7 }, JSON.stringify({ password: "secret" }));
    await destroyMe(ctx);
    expect(sent.status).toBe(400);
  });
  it("asks no password once the project turns it off", async () => {
    process.env.CAMIS_ACCOUNT_DELETION_REQUIRES_PASSWORD = "false";
    const { ctx, sent } = context({ id: 7 });
    await destroyMe(ctx);
    expect(sent.status).toBe(200);
    expect(fake.log).toContain("remove user 7 (tx)");
  });
  it("lets a failure out of the transaction, the user not removed", async () => {
    fake.fail = "m1";
    const { ctx } = context({ id: 7 }, JSON.stringify({ password: "secret" }));
    await expect(destroyMe(ctx)).rejects.toThrow("refused");
    expect(fake.log).not.toContain("remove user 7 (tx)");
  });
});

describe("requiresPassword", () => {
  it.each([
    [undefined, true],
    ["", true],
    ["true", true],
    ["no", true],
    ["false", false],
    ["FALSE", false],
    ["0", false],
    [" false ", false],
  ])("reads %j as %s", (value, expected) => {
    expect(requiresPassword(value)).toBe(expected);
  });
});

describe("readBody", () => {
  it("refuses a body that is not JSON with 415, unread", async () => {
    const { ctx } = context({ id: 7 }, "password=secret", "application/x-www-form-urlencoded");
    await expect(readBody(ctx)).rejects.toMatchObject({ status: 415 });
  });
  it("refuses a body past its bound with 413", async () => {
    const { ctx } = context({ id: 7 }, JSON.stringify({ password: "x".repeat(MAX_BODY_BYTES) }));
    await expect(readBody(ctx)).rejects.toMatchObject({ status: 413 });
  });
  it("reads a JSON object, and anything else as none", async () => {
    expect(await readBody(context({ id: 7 }, '{"password":"p"}').ctx)).toEqual({ password: "p" });
    expect(await readBody(context({ id: 7 }, '["p"]').ctx)).toEqual({});
    expect(await readBody(context({ id: 7 }).ctx)).toEqual({});
  });
});
