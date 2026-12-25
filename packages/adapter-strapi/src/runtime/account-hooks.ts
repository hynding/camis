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
  params: { where?: Row; data?: Row };
  result?: unknown;
  /** Each subscriber's own, kept from a call's before to its after. */
  state: { updated?: unknown[]; passwords?: unknown[]; deleted?: Row[] };
}

interface HooksStrapi {
  db: {
    query(uid: string): { findMany(params: { where: Row }): Promise<Row[]> };
    lifecycles: { subscribe(subscriber: object): unknown };
  };
}

interface HooksPlugin {
  register?: ((deps: { strapi: unknown }) => unknown) | undefined;
}

const subscriber = (strapi: HooksStrapi, hooks: AccountHooks): object => {
  const accounts = (where: Row | undefined): Promise<Row[]> =>
    strapi.db.query(USER_UID).findMany({ where: where ?? {} });
  const byId = (ids: unknown[]): Promise<Row[]> =>
    ids.length === 0 ? Promise.resolve([]) : accounts({ id: { $in: ids } });
  const each = async (hook: Hook | undefined, records: readonly Row[]): Promise<void> => {
    if (hook !== undefined) for (const record of records) await hook(record);
  };
  const beforeUpdate = async ({ params, state }: UserEvent): Promise<void> => {
    const data = (params.data ??= {});
    await hooks.beforeUpdate?.(data);
    const setsPassword = hooks.afterPasswordChange !== undefined && data.password !== undefined;
    if (!setsPassword && hooks.afterUpdate === undefined) return;
    const found = await accounts(params.where);
    state.updated = found.map((account) => account.id);
    if (setsPassword)
      state.passwords = found
        .filter((account) => account.password !== data.password)
        .map((account) => account.id);
  };
  const afterUpdate = async ({ state }: UserEvent): Promise<void> => {
    if (hooks.afterUpdate !== undefined)
      await each(hooks.afterUpdate, await byId(state.updated ?? []));
    await each(hooks.afterPasswordChange, await byId(state.passwords ?? []));
  };
  const beforeDelete = async ({ params, state }: UserEvent): Promise<void> => {
    if (hooks.beforeDelete === undefined && hooks.afterDelete === undefined) return;
    state.deleted = await accounts(params.where);
    await each(hooks.beforeDelete, state.deleted);
  };
  const afterDelete = ({ state }: UserEvent): Promise<void> =>
    each(hooks.afterDelete, state.deleted ?? []);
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
    beforeDeleteMany: beforeDelete,
    afterDeleteMany: afterDelete,
  };
};

/** Runs the hooks, from the users-permissions plugin's register, before any account can be written. */
export const runAccountHooks = (plugin: HooksPlugin, hooks: AccountHooks): void => {
  const { register } = plugin;
  plugin.register = async (deps) => {
    const strapi = deps.strapi as HooksStrapi;
    strapi.db.lifecycles.subscribe(subscriber(strapi, hooks));
    await register?.(deps);
  };
};
