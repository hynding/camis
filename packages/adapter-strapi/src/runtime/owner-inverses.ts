// Keeps an owner from being written from the user's side of the relation (issue #136), copied into
// each generated project where a relation a grant assigns has an inverse on the user, as
// src/accounts/owner-inverses.ts. The type's own routes drop an assigned relation from every
// caller's body; users-permissions' POST and PUT /api/users take any attribute of the user's, so
// `{"memos": [7]}` would make memo 7 that user's, for a role or a token that may write users.
// What names one is dropped there too, silently. The Content Manager's own controller, and the
// project's code calling the document service, write what they like.

/** The parts of Strapi it reaches. */
export interface OwnerInversesStrapi {
  get(name: "controllers"): { extend(uid: string, wrap: (current: Controller) => object): unknown };
  config: { get(path: string): unknown };
}

type Controller = Record<string, unknown>;

interface Context {
  request: { body?: unknown };
}

type Action = (this: unknown, ctx: Context, ...rest: unknown[]) => unknown;

const without = (body: unknown, attributes: readonly string[]): unknown =>
  typeof body !== "object" || body === null || Array.isArray(body)
    ? body
    : Object.fromEntries(Object.entries(body).filter(([key]) => !attributes.includes(key)));

/**
 * The controller, each named action sent its body without what `dropped` answers. Its actions are
 * all its own: at a boot users-permissions deletes the permissions of those it finds on no
 * controller, and it does not look at the prototype.
 */
const dropping = (
  controller: Controller,
  names: readonly string[],
  dropped: () => readonly string[],
): Controller => {
  const result = Object.create(controller) as Controller;
  for (const name in controller) result[name] = controller[name];
  for (const name of names) {
    const action = result[name];
    if (typeof action !== "function") continue;
    result[name] = function (this: unknown, ctx: Context, ...rest: unknown[]) {
      ctx.request.body = without(ctx.request.body, dropped());
      return (action as Action).call(this, ctx, ...rest);
    };
  }
  return result;
};

/** The Strapi instances held to it already: the extension and camis's safeguards both ask. */
const held = new WeakSet<object>();

/** Holds the user API to it; `attributes` are the user's inverses of the relations grants assign. */
export const dropOwnerInverses = (
  strapi: OwnerInversesStrapi,
  attributes: readonly string[],
): void => {
  if (held.has(strapi)) return;
  held.add(strapi);
  const controllers = strapi.get("controllers");
  controllers.extend("plugin::users-permissions.user", (user) =>
    dropping(user, ["create", "update"], () => attributes),
  );
  // A registration naming one is refused (400) unless the project's config lets that name through.
  const registrable = (): readonly string[] => {
    const register = strapi.config.get("plugin::users-permissions.register");
    const allowed = (register as { allowedFields?: unknown } | null | undefined)?.allowedFields;
    return Array.isArray(allowed) ? attributes.filter((name) => allowed.includes(name)) : [];
  };
  controllers.extend("plugin::users-permissions.auth", (auth) =>
    dropping(auth, ["register"], registrable),
  );
};
