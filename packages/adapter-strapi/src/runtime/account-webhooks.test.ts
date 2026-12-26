import { beforeEach, describe, expect, it } from "vitest";
import { limitAccountWebhooks, type AccountWebhooksStrapi } from "./account-webhooks";
import { registry } from "./__fixtures__/registry";

// The webhooks a write of an account is sent to. @strapi/core is not installed here: a stand-in
// queues, picks and runs webhooks as Strapi 5.67's runner does, on events emitted once the write's
// transaction is over, as its document service emits them. scripts/accounts-smoke.ts sends real ones.

const USER = "plugin::users-permissions.user";
const NOTE = "api::note.note";

type Row = Record<string, unknown>;
interface Info {
  uid?: string;
  model?: string;
  entry?: Row;
}
interface Webhook {
  name: string;
  events: string[];
  contentTypeEvents?: Record<string, string[]>;
}

const account: Row = {
  id: 7,
  documentId: "ada",
  username: "ada",
  notes: [
    { id: 1, documentId: "n1", text: "private" },
    { id: 2, documentId: "n2" },
  ],
  role: { id: 3, documentId: "r", name: "Author" },
  manager: null,
};

let webhooks: Webhook[];
let sent: { to: string; event: string; info: Info }[];
let audited: Info[];

class Runner {
  waiting: { event: string; info: Info }[] = [];
  queue = {
    enqueue: (payload: { event: string; info: Info }): void => void this.waiting.push(payload),
  };
  async run(webhook: Webhook, event: string, info: Info = {}): Promise<{ statusCode: number }> {
    sent.push({ to: webhook.name, event, info });
    return { statusCode: 200 };
  }
  /** The queue's worker, which may come to an event long after it, in another's context. */
  async work(): Promise<void> {
    for (const { event, info } of this.waiting.splice(0))
      for (const webhook of webhooks)
        if (
          webhook.events.includes(event) ||
          webhook.contentTypeEvents?.[info.uid!]?.includes(event) === true
        )
          await this.run(webhook, event, info);
  }
}

const setUp = () => {
  const runner = new Runner();
  const emit = async (event: string, uid: string, entry: Row): Promise<void> => {
    await new Promise((done) => setImmediate(done));
    const info = { uid, model: "m", entry };
    audited.push(info);
    runner.queue.enqueue({ event, info });
  };
  const services = registry(
    {
      [USER]: {
        greeting: "hello",
        async add(this: { greeting: string }, values: Row) {
          await emit("entry.create", USER, account);
          return { ...values, by: this.greeting };
        },
        async edit(id: unknown, params: Row) {
          await emit("entry.update", USER, account);
          // As a hook on the account that writes an entry of the project's.
          await emit("entry.update", NOTE, { id: 1 });
          return { id, ...params };
        },
      },
    },
    () => strapi,
  );
  const strapi = {
    get: (name: "services" | "webhookRunner") => (name === "services" ? services : runner),
    getModel: () => ({
      attributes: {
        username: { type: "string" },
        notes: { type: "relation" },
        role: { type: "relation" },
        manager: { type: "relation" },
      },
    }),
  };
  limitAccountWebhooks(strapi as unknown as AccountWebhooksStrapi);
  limitAccountWebhooks(strapi as unknown as AccountWebhooksStrapi);
  const user = services.get(USER) as {
    add(values: Row): Promise<unknown>;
    edit(id: unknown, params: Row): Promise<unknown>;
  };
  return { runner, emit, user };
};

/** Who was told of the account itself. */
const told = () => sent.filter(({ info }) => info.uid === USER).map(({ to }) => to);

beforeEach(() => {
  sent = [];
  audited = [];
  webhooks = [
    { name: "all", events: ["entry.create", "entry.update"] },
    { name: "accounts", events: [], contentTypeEvents: { [USER]: ["entry.update"] } },
    { name: "notes", events: [], contentTypeEvents: { [NOTE]: ["entry.create", "entry.update"] } },
  ];
});

describe("the webhooks of a write of an account", () => {
  it("sends a write of the user service to a webhook that names accounts alone", async () => {
    const { runner, user } = setUp();
    await user.edit(7, { username: "ada" });
    await runner.work();
    expect(told()).toEqual(["accounts"]);
  });

  it("sends a registration to none that names another event of theirs", async () => {
    const { runner, user } = setUp();
    await user.add({});
    await runner.work();
    expect(told()).toEqual([]);
    webhooks[1]!.contentTypeEvents![USER]!.push("entry.create");
    await user.add({});
    await runner.work();
    expect(told()).toEqual(["accounts"]);
  });

  it("sends what else the write brings about as ever", async () => {
    const { runner, user } = setUp();
    await user.edit(7, {});
    await runner.work();
    expect(sent.filter(({ info }) => info.uid === NOTE).map(({ to }) => to)).toEqual([
      "all",
      "notes",
    ]);
  });

  it("sends an edit in the Content Manager to every webhook, as it is", async () => {
    const { runner, emit, user } = setUp();
    // At the same moment as one of the user service's, of the same account.
    await Promise.all([user.edit(7, {}), emit("entry.update", USER, account)]);
    await runner.work();
    expect(told().sort()).toEqual(["accounts", "accounts", "all"]);
    expect(sent.find(({ to, info }) => to === "all" && info.uid === USER)!.info.entry).toBe(
      account,
    );
  });

  it("names an account's related entries without what they hold", async () => {
    const { runner, user } = setUp();
    await user.edit(7, {});
    await runner.work();
    expect(sent.find(({ to }) => to === "accounts")!.info).toEqual({
      uid: USER,
      model: "m",
      entry: {
        id: 7,
        documentId: "ada",
        username: "ada",
        notes: [
          { id: 1, documentId: "n1" },
          { id: 2, documentId: "n2" },
        ],
        role: { id: 3, documentId: "r" },
        manager: null,
      },
    });
  });

  it("leaves what others hear of the write, the audit log, as it is", async () => {
    const { user, runner } = setUp();
    await user.edit(7, {});
    await runner.work();
    expect(audited[0]!.entry).toBe(account);
    expect(account.notes).toHaveLength(2);
    expect((account.notes as Row[])[0]).toHaveProperty("text");
  });

  it("answers as the service does, and sends a webhook's test", async () => {
    const { user, runner } = setUp();
    expect(await user.add({ username: "ada" })).toEqual({ username: "ada", by: "hello" });
    expect(await user.edit(7, { username: "b" })).toEqual({ id: 7, username: "b" });
    expect(await runner.run(webhooks[0]!, "trigger-test")).toEqual({ statusCode: 200 });
    expect(sent.map(({ event }) => event)).toEqual(["trigger-test"]);
  });
});
