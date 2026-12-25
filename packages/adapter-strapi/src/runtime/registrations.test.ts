import { describe, expect, it } from "vitest";
import {
  keepAccountDeletion,
  keepBootstrap,
  keepCronTasks,
  keepEndpointGuards,
  keepUserAttributes,
  withEndpointGuards,
  type StrapiInstance,
} from "./registrations";

const GUARDS = { cors: "global::camis_endpoint_cors", guards: "global::camis_endpoint_guards" };
const USER = "plugin::users-permissions.user";

describe("the endpoint guards in a protected config/middlewares", () => {
  it("are put where they hold", () => {
    expect(
      withEndpointGuards(
        ["strapi::errors", "strapi::cors", "strapi::query", "strapi::body"],
        GUARDS,
      ),
    ).toEqual([
      "strapi::errors",
      GUARDS.cors,
      "strapi::cors",
      GUARDS.guards,
      "strapi::query",
      "strapi::body",
    ]);
  });

  it("are moved ahead of what they guard against, and left where they already are", () => {
    const right = [GUARDS.cors, { name: "strapi::cors" }, "strapi::query", GUARDS.guards];
    expect(withEndpointGuards([...right, { name: "strapi::body", config: {} }], GUARDS)).toEqual([
      ...right,
      { name: "strapi::body", config: {} },
    ]);
    expect(
      withEndpointGuards(["strapi::cors", "strapi::body", GUARDS.guards, GUARDS.cors], GUARDS),
    ).toEqual([GUARDS.cors, "strapi::cors", GUARDS.guards, "strapi::body"]);
    // A body read before CORS is answered: the guards still come before it.
    expect(withEndpointGuards(["strapi::body", "strapi::cors"], GUARDS)).toEqual([
      GUARDS.guards,
      "strapi::body",
      GUARDS.cors,
      "strapi::cors",
    ]);
  });
});

/** A Strapi's config, by dotted path, and what the registrations reach of the rest. */
const strapiWith = (config: Record<string, unknown>, app?: StrapiInstance["app"]) => {
  const registered: string[] = [];
  const controllers: Record<string, Record<string, unknown>> = {
    [USER]: { find: "find" },
  };
  const strapi = {
    ...(app === undefined ? {} : { app }),
    config: {
      get: (path: string, otherwise: unknown) => config[path] ?? otherwise,
      set: (path: string, value: unknown) => (config[path] = value),
    },
    admin: {
      services: {
        permission: {
          conditionProvider: {
            async register({ name }: { name: string }) {
              if (registered.includes(name)) throw new Error(`Duplicated item key: ${name}`);
              registered.push(name);
            },
          },
        },
      },
    },
    contentTypes: { [USER]: { attributes: { username: { type: "string" } } } },
    get: () => ({
      extend: (uid: string, wrap: (current: Record<string, unknown>) => object) => {
        controllers[uid] = wrap(controllers[uid]!) as Record<string, unknown>;
      },
    }),
    routes: [{ method: "DELETE", path: "/users/:id" }] as { method: string; path: string }[],
    plugin: () => ({ routes: { "content-api": { routes: strapi.routes } } }),
  };
  return { strapi: strapi as typeof strapi & StrapiInstance, config, registered, controllers };
};

describe("the other registrations", () => {
  it("sets the guarded middlewares, and the tasks beside the project's own", () => {
    const { strapi, config } = strapiWith({
      middlewares: ["strapi::cors", "strapi::body"],
      "server.cron.tasks": { mine: 1, purge: "changed" },
    });
    keepEndpointGuards(strapi, { guards: GUARDS.guards });
    keepCronTasks(strapi, { purge: "camis", digest: 2 });
    expect(config.middlewares).toEqual(["strapi::cors", GUARDS.guards, "strapi::body"]);
    expect(config["server.cron.tasks"]).toEqual({ mine: 1, purge: "changed", digest: 2 });
  });

  it("seeds the roles ahead of a project's bootstrap that seeds nothing", async () => {
    const ran: string[] = [];
    const { strapi } = strapiWith(
      {},
      {
        bootstrap: () => {
          ran.push("project");
        },
      },
    );
    keepBootstrap(strapi, { bootstrap: async () => ran.push("camis") }, []);
    await strapi.app!.bootstrap!({ strapi });
    expect(ran).toEqual(["camis", "project"]);
    const none = strapiWith({}).strapi;
    keepBootstrap(none, { bootstrap: async () => ran.push("camis") }, []);
    await none.app!.bootstrap!({ strapi: none });
    expect(ran).toEqual(["camis", "project", "camis"]);
  });

  it("lets a copy of the generated bootstrap register the same conditions, once", async () => {
    const own = { name: "own", plugin: "admin" };
    const mine = { name: "mine", plugin: "admin" };
    const seed = async ({ strapi }: { strapi: StrapiInstance }) =>
      strapi.admin.services.permission.conditionProvider.register(own);
    const { strapi, registered } = strapiWith(
      {},
      {
        bootstrap: async (deps) => {
          await seed(deps);
          await deps.strapi.admin.services.permission.conditionProvider.register(mine);
        },
      },
    );
    keepBootstrap(strapi, { bootstrap: seed }, [own]);
    await strapi.app!.bootstrap!({ strapi });
    expect(registered).toEqual(["own", "mine"]);
    // Strapi's own answer to a duplicate is back once the bootstrap has run.
    await expect(seed({ strapi })).rejects.toThrow("Duplicated item key");
  });

  it("adds the user's attributes and DELETE /users/me but where the copy has them", () => {
    const { strapi, controllers } = strapiWith({});
    keepUserAttributes(strapi, { username: "other", notes: { type: "relation" } });
    expect(strapi.contentTypes[USER]!.attributes).toEqual({
      username: { type: "string" },
      notes: { type: "relation" },
    });
    const destroyMe = () => undefined;
    keepAccountDeletion(strapi, destroyMe);
    keepAccountDeletion(strapi, () => "again");
    expect(strapi.routes.map((r) => r.path)).toEqual(["/users/me", "/users/:id"]);
    expect(controllers[USER]!.destroyMe).toBe(destroyMe);
    expect(controllers[USER]!.find).toBe("find");
    // Its own, or users-permissions deletes the action's permissions at the next boot.
    expect(Object.keys(controllers[USER]!).sort()).toEqual(["destroyMe", "find"]);
  });
});
