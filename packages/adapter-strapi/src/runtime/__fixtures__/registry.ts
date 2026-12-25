// Strapi's registry of services or controllers, as far as the runtimes use it: a factory is
// called once, when it is first asked for, and what extend() returns takes its place.

type Registered = Record<string, unknown>;

export interface Registry {
  get(uid: string): Registered;
  extend(uid: string, wrap: (current: Registered) => object): void;
}

export const registry = (registered: Registered, strapi: () => unknown): Registry => {
  const instances = new Map<string, Registered>();
  const get = (uid: string): Registered => {
    if (!instances.has(uid)) {
      const item = registered[uid];
      if (item === undefined) throw new Error(`${uid} doesn't exist`);
      instances.set(
        uid,
        (typeof item === "function"
          ? (item as (deps: { strapi: unknown }) => unknown)({ strapi: strapi() })
          : item) as Registered,
      );
    }
    return instances.get(uid)!;
  };
  return {
    get,
    extend: (uid, wrap) => void instances.set(uid, wrap(get(uid)) as Registered),
  };
};

/** A controller with one more action, as camis adds account deletion: the rest is on its prototype. */
export const withAction = (controller: Registered, added: Registered): Registered =>
  Object.assign(Object.create(controller) as object, added) as Registered;
