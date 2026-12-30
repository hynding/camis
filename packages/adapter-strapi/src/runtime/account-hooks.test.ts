import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database, Model } from "@strapi/database";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAccountHooks, type AccountHooks } from "./account-hooks";
import { openDatabase, SERVERS } from "./__fixtures__/servers";

// A project's hooks on the built-in User (issue #159), on Strapi's own query engine: whichever
// code writes the account, as every writer goes through its lifecycles.

const USER = "plugin::users-permissions.user";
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
    },
  },
] as unknown as Model[];

let db: Database;
let ran: string[] = [];
let failing: string | undefined;

const told =
  (trigger: string) =>
  async (account: Record<string, unknown>): Promise<void> => {
    ran.push(`${trigger} ${String(account.id ?? "-")} ${String(account.email)}`);
    if (failing === trigger) throw new Error(`refused by ${trigger}`);
  };
const hooks: AccountHooks = {
  async beforeCreate(data) {
    await told("beforeCreate")(data);
    data.username = String(data.username).trim();
  },
  afterCreate: told("afterCreate"),
  beforeUpdate: told("beforeUpdate"),
  afterUpdate: told("afterUpdate"),
  beforeDelete: told("beforeDelete"),
  afterDelete: told("afterDelete"),
  afterPasswordChange: told("afterPasswordChange"),
};

describe("a hook on the built-in User", () => {
  let directory: string;
  const users = () => db.query(USER);

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "camis-account-hooks-"));
    db = await openDatabase(SERVERS[0]!, directory, models);
    // Strapi's query engine opens its own transactions through the global strapi.
    (globalThis as { strapi?: unknown }).strapi = { db };
    const strapi = { db };
    runAccountHooks(strapi, hooks);
    // A second registration, as a protected copy of the extension beside camis's own, runs none twice.
    runAccountHooks(strapi, hooks);
  });
  afterAll(async () => {
    delete (globalThis as { strapi?: unknown }).strapi;
    await db.destroy();
    rmSync(directory, { recursive: true, force: true });
  });
  beforeEach(async () => {
    failing = undefined;
    await db.getConnection("up_users").delete();
    await users().create({
      data: { id: 1, username: " ada ", email: "ada@example.test", password: "one" },
    });
    ran = [];
  });

  it("runs once the password is another, and on no other update", async () => {
    await users().update({ where: { id: 1 }, data: { username: "ada" } });
    await users().update({ where: { id: 1 }, data: { username: "ada", password: "one" } });
    expect(ran.filter((line) => line.startsWith("afterPasswordChange"))).toEqual([]);
    await users().update({ where: { id: 1 }, data: { password: "two" } });
    expect(ran.at(-1)).toBe("afterPasswordChange 1 ada@example.test");
  });

  it("runs for each account one write gives a new password", async () => {
    await users().create({ data: { id: 2, email: "grace@example.test", password: "same" } });
    ran = [];
    await users().updateMany({ where: {}, data: { password: "same" } });
    expect(ran.filter((line) => line.startsWith("afterPasswordChange"))).toEqual([
      "afterPasswordChange 1 ada@example.test",
    ]);
  });

  it("runs on the account's own triggers, a hook's output written with the record", async () => {
    await users().create({ data: { id: 2, username: " grace ", email: "grace@example.test" } });
    expect((await users().findOne({ where: { id: 2 } }))!.username).toBe("grace");
    await users().update({ where: { id: 2 }, data: { email: "hopper@example.test" } });
    await users().delete({ where: { id: 2 } });
    expect(ran).toEqual([
      "beforeCreate 2 grace@example.test",
      "afterCreate 2 grace@example.test",
      "beforeUpdate - hopper@example.test",
      "afterUpdate 2 hopper@example.test",
      "beforeDelete 2 hopper@example.test",
      "afterDelete 2 hopper@example.test",
    ]);
  });

  it("runs for the account written alone, where others match the write's filter", async () => {
    await users().create({ data: { id: 2, email: "grace@example.test", password: "one" } });
    ran = [];
    const written = (await users().update({
      where: { password: "one" },
      data: { password: "two" },
    })) as { id: number; email: string };
    expect(ran).toEqual([
      "beforeUpdate - undefined",
      `afterUpdate ${written.id} ${written.email}`,
      `afterPasswordChange ${written.id} ${written.email}`,
    ]);
    ran = [];
    const removed = (await users().delete({ where: { id: { $gt: 0 } } })) as typeof written;
    expect(ran).toEqual([
      `beforeDelete ${removed.id} ${removed.email}`,
      `afterDelete ${removed.id} ${removed.email}`,
    ]);
  });

  it("runs after a bulk delete for the accounts it removed, whichever way it was filtered", async () => {
    await users().create({ data: { id: 2, email: "grace@example.test" } });
    ran = [];
    await users().deleteMany({ filters: { email: "grace@example.test" } } as never);
    expect(ran.filter((line) => line.startsWith("afterDelete"))).toEqual([
      "afterDelete 2 grace@example.test",
    ]);
  });

  it("runs for every account a bulk delete removes", async () => {
    await users().create({ data: { id: 2, email: "grace@example.test" } });
    ran = [];
    await users().deleteMany({ where: {} });
    expect(ran.sort()).toEqual([
      "afterDelete 1 ada@example.test",
      "afterDelete 2 grace@example.test",
      "beforeDelete 1 ada@example.test",
      "beforeDelete 2 grace@example.test",
    ]);
  });

  it("stops the delete by throwing before it, and undoes a change in a transaction after it", async () => {
    failing = "beforeDelete";
    await expect(users().delete({ where: { id: 1 } })).rejects.toThrow("refused by beforeDelete");
    expect(await users().count({ where: { id: 1 } })).toBe(1);
    failing = "afterPasswordChange";
    await expect(
      db.transaction(() => users().update({ where: { id: 1 }, data: { password: "two" } })),
    ).rejects.toThrow("refused by afterPasswordChange");
    expect((await users().findOne({ where: { id: 1 } }))!.password).toBe("one");
  });
});
