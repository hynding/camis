import { describe, expect, it } from "vitest";
import { dropOwnerInverses, type OwnerInversesStrapi } from "./owner-inverses";

// The user API's create and update take any relation of the user's, whoever asks: the inverse of
// an assigned relation is that relation's other side, so a write of it would name an owner.

type Context = { request: { body?: unknown } };
type Action = (this: unknown, ctx: Context, next?: unknown) => Promise<unknown>;

const strapiWith = (allowedFields?: unknown) => {
  const seen: Record<string, unknown> = {};
  const recording =
    (name: string): Action =>
    async (ctx) => {
      seen[name] = ctx.request.body;
      return name;
    };
  const controllers: Record<string, Record<string, unknown>> = {
    "plugin::users-permissions.user": {
      create: recording("create"),
      update: recording("update"),
      find: recording("find"),
      destroyMe: recording("destroyMe"),
    },
    "plugin::users-permissions.auth": { register: recording("register"), me: recording("me") },
  };
  const strapi: OwnerInversesStrapi = {
    get: () => ({
      extend(uid, wrap) {
        controllers[uid] = wrap(controllers[uid]!) as Record<string, unknown>;
      },
    }),
    config: {
      get: (path) => (path === "plugin::users-permissions.register" ? { allowedFields } : null),
    },
  };
  const ask = async (kind: "user" | "auth", action: string, body: unknown) => {
    const controller = controllers[`plugin::users-permissions.${kind}`]!;
    const answer = await (controller[action] as Action)({ request: { body } });
    expect(answer).toBe(action);
    return seen[action];
  };
  return { strapi, controllers, ask };
};

describe("dropOwnerInverses", () => {
  it.each(["create", "update"])(
    "takes the inverses out of what the user API's %s is sent, in any form",
    async (action) => {
      const { strapi, ask } = strapiWith();
      dropOwnerInverses(strapi, ["memos", "profile"]);
      for (const value of [[1], 1, null, { connect: [1] }, { set: [] }, { disconnect: [1] }])
        expect(
          await ask("user", action, { username: "b", memos: value, profile: value, likes: [2] }),
        ).toEqual({ username: "b", likes: [2] });
    },
  );
  it("leaves every other action, its body and a body that is no object as they come", async () => {
    const { strapi, controllers, ask } = strapiWith();
    dropOwnerInverses(strapi, ["memos"]);
    expect(await ask("user", "find", { memos: [1] })).toEqual({ memos: [1] });
    expect(await ask("user", "update", undefined)).toBeUndefined();
    expect(await ask("user", "update", [1])).toEqual([1]);
    // users-permissions deletes the permissions of actions that are not the controller's own.
    expect(Object.keys(controllers["plugin::users-permissions.user"]!)).toEqual([
      "create",
      "update",
      "find",
      "destroyMe",
    ]);
  });
  // Strapi refuses a registration naming one (400) unless the project's config lets it through.
  it("takes one out of a registration only where the project's config allows it", async () => {
    const strict = strapiWith();
    dropOwnerInverses(strict.strapi, ["memos"]);
    expect(await strict.ask("auth", "register", { memos: [1] })).toEqual({ memos: [1] });
    const lax = strapiWith(["nickname", "memos"]);
    dropOwnerInverses(lax.strapi, ["memos", "marks"]);
    expect(await lax.ask("auth", "register", { nickname: "b", memos: [1], marks: [1] })).toEqual({
      nickname: "b",
      marks: [1],
    });
  });
});
