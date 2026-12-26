// The webhooks a write of an account is sent to (issue #165), copied into each generated project as
// src/accounts/webhooks.ts. users-permissions' user service (registrations, forgotten and changed
// passwords, PUT /api/users) writes through Strapi's document service since 5.67, which tells every
// webhook on entry.create or entry.update of it, with what each related entry holds: a guest who
// asks for another's reset mail would send that account's private entries. Such a write is sent only
// to a webhook that names accounts for the event, and there a related entry is its id alone. An
// administrator's edit in the Content Manager is sent to every webhook, as before.
//
// The events themselves are left as they are: Strapi's audit log listens to them too.

import { AsyncLocalStorage } from "node:async_hooks";

const USER_UID = "plugin::users-permissions.user";

type Row = Record<string, unknown>;

interface Info {
  uid?: unknown;
  entry?: Row | null;
}

interface Webhook {
  /** The events it is sent of one type alone, by the type's uid. */
  contentTypeEvents?: Record<string, readonly string[]>;
}

interface WebhookRunner {
  queue: { enqueue(payload: { event: string; info?: Info }): unknown };
  run(webhook: Webhook, event: string, info?: Info): Promise<unknown>;
}

interface Scope {
  onCommit(done: () => unknown): void;
}

type Transaction = (work?: (scope: Scope) => unknown, ...rest: unknown[]) => Promise<unknown>;

interface UserService {
  add(this: unknown, ...args: unknown[]): Promise<unknown>;
  edit(this: unknown, ...args: unknown[]): Promise<unknown>;
}

export interface AccountWebhooksStrapi {
  get(name: "services"): { extend(uid: string, wrap: (current: Row) => object): unknown };
  get(name: "webhookRunner"): WebhookRunner;
  db: { transaction: Transaction };
  getModel(uid: string): { attributes: Record<string, { type: string }> };
}

/** Set while the user service writes, and in what waits for its commit: the event then. */
const serving = new AsyncLocalStorage<boolean>();

const markedUserService = <S extends UserService>(user: S): S => ({
  ...user,
  add(...args: unknown[]) {
    return serving.run(true, () => user.add.apply(this, args));
  },
  edit(...args: unknown[]) {
    return serving.run(true, () => user.edit.apply(this, args));
  },
});

/** A related entry, or several, without what they hold. */
const named = (related: unknown): unknown => {
  if (Array.isArray(related)) return related.map(named);
  if (typeof related !== "object" || related === null) return related;
  const { id, documentId } = related as Row;
  return { id, documentId };
};

/** The event with the account's own fields alone; a copy, as others are given the same one. */
const withoutRelated = (strapi: AccountWebhooksStrapi, info: Info): Info => {
  const { attributes } = strapi.getModel(USER_UID);
  const entry = Object.entries(info.entry ?? {}).map(([name, value]) => [
    name,
    attributes[name]?.type === "relation" ? named(value) : value,
  ]);
  return { ...info, entry: Object.fromEntries(entry) as Row };
};

/**
 * Strapi tells of a write in what waits for the commit, which runs where the transaction was begun:
 * for one the project began, around the user service. What the service leaves waiting is marked.
 */
const markedCommit = (db: AccountWebhooksStrapi["db"]): void => {
  const transaction = db.transaction.bind(db);
  db.transaction = (work, ...rest) =>
    work === undefined || serving.getStore() !== true
      ? transaction(work, ...rest)
      : transaction(
          (scope) =>
            work({
              ...scope,
              onCommit: (done) => scope.onCommit(() => serving.run(true, done)),
            }),
          ...rest,
        );
};

/** The Strapi instances whose webhooks are limited already. */
const limited = new WeakSet<object>();

/** Limits, from a register, the webhooks that a write of the user service is sent to. */
export const limitAccountWebhooks = (strapi: AccountWebhooksStrapi): void => {
  if (limited.has(strapi)) return;
  limited.add(strapi);
  strapi
    .get("services")
    .extend(USER_UID, (user) => markedUserService(user as unknown as UserService));
  markedCommit(strapi.db);
  const runner = strapi.get("webhookRunner");
  /** The events of the user service's writes: the queue comes to one in no context of its own. */
  const served = new WeakSet<object>();
  const { queue } = runner;
  const enqueue = queue.enqueue.bind(queue);
  queue.enqueue = (payload) => {
    if (payload.info?.uid === USER_UID && serving.getStore() === true) served.add(payload.info);
    return enqueue(payload);
  };
  const run = runner.run.bind(runner);
  runner.run = async (webhook, event, info) => {
    if (info === undefined || !served.has(info)) return run(webhook, event, info);
    const asked = webhook.contentTypeEvents?.[USER_UID]?.includes(event) === true;
    return asked ? run(webhook, event, withoutRelated(strapi, info)) : undefined;
  };
};
