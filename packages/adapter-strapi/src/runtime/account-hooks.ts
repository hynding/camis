// Runs the project's hooks on its accounts (issue #159), copied into a project that has any as
// src/accounts/run-hooks.ts. The user content type is the users-permissions plugin's, so no
// lifecycles.ts of the project's can stand beside it; its hooks subscribe to the query engine's
// lifecycles instead, which every writer of an account goes through: the auth endpoints, the API,
// the Content Manager and the project's own code.
//
// A hook runs where the write does. One that throws before a write stops it; one that throws after
// undoes it where the write is in a transaction, as those of the endpoints and Content Manager are.

const USER_UID = "plugin::users-permissions.user";

type Row = Record<string, unknown>;
type Hook = (record: Row) => Promise<void>;

/** The project's hooks by trigger: given the data to be written, or the account as it is stored. */
export interface AccountHooks {
  beforeCreate?: Hook;
  afterCreate?: Hook;
  beforeUpdate?: Hook;
  afterUpdate?: Hook;
  beforeDelete?: Hook;
  afterDelete?: Hook;
  afterPasswordChange?: Hook;
}

interface UserEvent {
  params: { where?: Row; data?: Row; filters?: Row; _q?: string };
  result?: unknown;
  /** Each subscriber's own, kept from a call's before to its after. */
  state: { found?: unknown[]; passwords?: unknown[]; removing?: Row[] };
}

export interface HooksStrapi {
  db: {
    query(uid: string): {
      findOne(params: { where: Row }): Promise<Row | null>;
      findMany(params: { where: Row; filters?: Row; _q?: string }): Promise<Row[]>;
    };
    lifecycles: { subscribe(subscriber: object): unknown };
  };
}

const subscriber = (strapi: HooksStrapi, hooks: AccountHooks): object => {
  const users = () => strapi.db.query(USER_UID);
  const accounts = (where: Row | undefined): Promise<Row[]> =>
    users().findMany({ where: where ?? {} });
  const byId = (ids: readonly unknown[]): Promise<Row[]> =>
    ids.length === 0 ? Promise.resolve([]) : accounts({ id: { $in: ids } });
  const each = async (hook: Hook | undefined, records: readonly Row[]): Promise<void> => {
    if (hook !== undefined) for (const record of records) await hook(record);
  };
  /** The accounts a call wrote, of those its filter found: one on one writes the first alone. */
  const written = (result: unknown, found: readonly unknown[] = []): readonly unknown[] => {
    const id = (result as Row | null)?.id;
    return id === undefined ? found : found.filter((one) => one === id);
  };
  const beforeUpdate = async ({ params, state }: UserEvent): Promise<void> => {
    const data = (params.data ??= {});
    await hooks.beforeUpdate?.(data);
    const setsPassword = hooks.afterPasswordChange !== undefined && data.password !== undefined;
    if (!setsPassword && hooks.afterUpdate === undefined) return;
    const found = await accounts(params.where);
    state.found = found.map((account) => account.id);
    if (setsPassword)
      state.passwords = found
        .filter((account) => account.password !== data.password)
        .map((account) => account.id);
  };
  const afterUpdate = async ({ result, state }: UserEvent): Promise<void> => {
    if (hooks.afterUpdate !== undefined)
      await each(hooks.afterUpdate, await byId(written(result, state.found)));
    await each(hooks.afterPasswordChange, await byId(written(result, state.passwords)));
  };
  const deletes = hooks.beforeDelete !== undefined || hooks.afterDelete !== undefined;
  const beforeDelete = async ({ params, state }: UserEvent): Promise<void> => {
    if (!deletes) return;
    const account = await users().findOne({ where: params.where ?? {} });
    state.removing = account === null ? [] : [account];
    await each(hooks.beforeDelete, state.removing);
  };
  const beforeDeleteMany = async ({ params, state }: UserEvent): Promise<void> => {
    if (!deletes) return;
    const { where, filters, _q } = params;
    state.removing = await users().findMany({
      where: where ?? {},
      ...(filters === undefined ? {} : { filters }),
      ...(_q === undefined ? {} : { _q }),
    });
    await each(hooks.beforeDelete, state.removing);
  };
  const afterDelete = ({ state }: UserEvent): Promise<void> =>
    each(hooks.afterDelete, state.removing ?? []);
  return {
    models: [USER_UID],
    async beforeCreate({ params }: UserEvent) {
      await hooks.beforeCreate?.((params.data ??= {}));
    },
    async afterCreate({ result }: UserEvent) {
      await each(hooks.afterCreate, [result as Row]);
    },
    beforeUpdate,
    afterUpdate,
    beforeUpdateMany: beforeUpdate,
    afterUpdateMany: afterUpdate,
    beforeDelete,
    afterDelete,
    beforeDeleteMany,
    afterDeleteMany: afterDelete,
  };
};

/** The Strapi instances whose accounts run the hooks already. */
const hooked = new WeakSet<object>();

/** Runs the hooks, from a register, before any account can be written. */
export const runAccountHooks = (strapi: HooksStrapi, hooks: AccountHooks): void => {
  if (hooked.has(strapi)) return;
  hooked.add(strapi);
  strapi.db.lifecycles.subscribe(subscriber(strapi, hooks));
};
