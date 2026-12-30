// What a generated file registers, registered again where a project's protected copy of the file
// replaced it (issue #156), copied as src/safeguards/registrations.ts into each project that
// protects one. Strapi runs an API module's register whatever src/index.ts, config/ and the
// plugins' extensions hold, after the plugins registered and before the database, the routes and
// the global middlewares are set up. Each registration below leaves alone what the protected copy
// already does, so a copy that kept the generated file's lines runs them once.

const USER = "plugin::users-permissions.user";

type Middleware = string | { name?: string; [option: string]: unknown };

interface Condition {
  name: string;
  plugin?: string;
}

interface Bootstrapped {
  bootstrap?: (deps: Deps) => unknown;
}

interface Route {
  method?: string;
  path?: string;
  [option: string]: unknown;
}

/** The parts of Strapi the registrations reach. */
export interface StrapiInstance {
  app?: Bootstrapped;
  config: {
    get<Value>(path: string, otherwise: Value): Value;
    set(path: string, value: unknown): unknown;
  };
  admin: {
    services: {
      permission: {
        conditionProvider: { register(condition: Condition): Promise<unknown> };
      };
    };
  };
  contentTypes: Record<string, { attributes: Record<string, unknown> }>;
  get(name: "controllers"): {
    extend(uid: string, wrap: (current: Record<string, unknown>) => object): unknown;
  };
  plugin(name: string): { routes: Record<string, { routes: Route[] }> };
}

interface Deps {
  strapi: StrapiInstance;
}

const nameOf = (entry: Middleware): string | undefined =>
  typeof entry === "string" ? entry : entry.name;

/**
 * The global middlewares with the endpoints' guards where they hold: `cors` answers before
 * Strapi's own CORS middleware, and `guards` refuses a request before its body is read.
 */
export const withEndpointGuards = (
  middlewares: readonly Middleware[],
  { cors, guards }: { cors?: string; guards?: string },
): Middleware[] => {
  const list = [...middlewares];
  const at = (name: string): number => list.findIndex((entry) => nameOf(entry) === name);
  const put = (name: string, before: string, place: () => number): void => {
    const current = at(name);
    const limit = at(before);
    if (current !== -1 && (limit === -1 || current < limit)) return;
    const [entry] = current === -1 ? [name] : list.splice(current, 1);
    list.splice(place(), 0, entry!);
  };
  const before = (name: string): number => (at(name) === -1 ? list.length : at(name));
  if (cors !== undefined) put(cors, "strapi::cors", () => before("strapi::cors"));
  if (guards !== undefined)
    put(guards, "strapi::body", () => {
      const body = before("strapi::body");
      const own = at("strapi::cors");
      return own !== -1 && own < body ? own + 1 : body;
    });
  return list;
};

export const keepEndpointGuards = (
  strapi: StrapiInstance,
  guards: { cors?: string; guards?: string },
): void => {
  strapi.config.set(
    "middlewares",
    withEndpointGuards(strapi.config.get("middlewares", []), guards),
  );
};

/** The scheduled tasks beside those config/server names; whether cron runs stays its setting. */
export const keepCronTasks = (strapi: StrapiInstance, tasks: Record<string, unknown>): void => {
  strapi.config.set("server.cron.tasks", {
    ...tasks,
    ...strapi.config.get("server.cron.tasks", {}),
  });
};

const conditionKey = ({ plugin, name }: Condition): string => `${plugin ?? ""}.${name}`;

/**
 * Runs camis's bootstrap (the roles, their permissions and conditions) before the project's own,
 * once Strapi's plugins have run theirs. A project's copy of the generated one registers the same
 * conditions again, which Strapi would refuse: they are skipped.
 */
export const keepBootstrap = (
  strapi: StrapiInstance,
  camis: { bootstrap: (deps: Deps) => Promise<unknown> },
  conditions: readonly unknown[],
): void => {
  const app: Bootstrapped = strapi.app ?? {};
  strapi.app = {
    ...app,
    async bootstrap(deps: Deps) {
      await camis.bootstrap(deps);
      if (app.bootstrap === undefined) return;
      const provider = strapi.admin.services.permission.conditionProvider;
      const { register } = provider;
      const registered = new Set((conditions as readonly Condition[]).map(conditionKey));
      provider.register = async (condition: Condition) =>
        registered.has(conditionKey(condition)) ? provider : register.call(provider, condition);
      try {
        await app.bootstrap(deps);
      } finally {
        provider.register = register;
      }
    },
  };
};

/** The users-permissions user's side of each relation that names an inverse on it. */
export const keepUserAttributes = (
  strapi: StrapiInstance,
  attributes: Record<string, unknown>,
): void => {
  const held = strapi.contentTypes[USER]!.attributes;
  for (const [name, attribute] of Object.entries(attributes)) held[name] ??= attribute;
};

/** DELETE /api/users/me, as the generated users-permissions extension registers it. */
export const keepAccountDeletion = (strapi: StrapiInstance, destroyMe: unknown): void => {
  strapi.get("controllers").extend(USER, (controller) => {
    if (controller.destroyMe !== undefined) return controller;
    // Extended, with each action its own: at a boot users-permissions deletes the permissions of
    // one it finds on no controller, and it does not look at the prototype.
    const extended = Object.create(controller) as Record<string, unknown>;
    for (const name in controller) extended[name] = controller[name];
    return Object.assign(extended, { destroyMe });
  });
  const { routes } = strapi.plugin("users-permissions").routes["content-api"]!;
  const served = routes.some((route) => route.method === "DELETE" && route.path === "/users/me");
  // Ahead of DELETE /users/:id, which would otherwise take "me" for an id.
  if (!served)
    routes.unshift({
      method: "DELETE",
      path: "/users/me",
      handler: "user.destroyMe",
      config: { prefix: "", middlewares: ["plugin::users-permissions.rateLimit"] },
    });
};
