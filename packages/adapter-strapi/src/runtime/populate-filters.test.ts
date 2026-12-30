import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validate } from "@strapi/utils";
import { guardPopulateFilters, type ValidatingStrapi } from "./populate-filters";

// Strapi's own validators over a few models, with an auth that may find the types it names: what a
// filter or a sort inside a populate is held to (issues #111 and #113).

const ARTICLE = "api::article.article";
const ALBUM = "api::album.album";
const HIDDEN = "api::hidden.hidden";
const PART = "shared.part";
const USER = "plugin::users-permissions.user";
const ROLE = "plugin::users-permissions.role";
const PERMISSION = "plugin::users-permissions.permission";
const FILE = "plugin::upload.file";

const relation = (target: string, kind = "manyToOne") => ({
  type: "relation",
  relation: kind,
  target,
});
const text = { type: "string" };
const model = (uid: string, attributes: object, modelType = "contentType") => ({
  uid,
  modelType,
  kind: "collectionType",
  options: {},
  attributes,
});
const models: Record<string, object> = Object.fromEntries(
  [
    model(ARTICLE, {
      title: text,
      writer: relation(USER),
      hidden: relation(HIDDEN),
      album: relation(ALBUM),
      parts: { type: "component", component: PART, repeatable: true },
      zone: { type: "dynamiczone", components: [PART] },
      subject: { type: "relation", relation: "morphToOne" },
      cover: { type: "media", multiple: false },
    }),
    // An attribute of the name of a query keyword is still an attribute where one is expected.
    model(ALBUM, { name: text, ref: relation(ARTICLE), filters: relation(ARTICLE) }),
    model(HIDDEN, { title: text }),
    model(PART, { label: text, hidden: relation(HIDDEN), by: relation(USER) }, "component"),
    model(USER, { username: text, role: relation(ROLE) }),
    model(ROLE, {
      type: text,
      name: text,
      permissions: relation(PERMISSION, "oneToMany"),
    }),
    model(PERMISSION, { action: text }),
    model(FILE, { name: text, related: { type: "relation", relation: "morphToMany" } }),
  ].map((m) => [m.uid, m]),
);

const holding = (...uids: string[]) => ({ scopes: uids.map((uid) => `${uid}.find`) });
const reader = holding(ARTICLE, ALBUM, USER);

const strapiWith = (): ValidatingStrapi => {
  const getModel = (uid: string) => models[uid];
  const validators = validate.createAPIValidators({ getModel } as never);
  return { getModel, contentAPI: { validate: validators } } as unknown as ValidatingStrapi;
};
let strapi: ValidatingStrapi;
const global = globalThis as { strapi?: unknown };
const before = global.strapi;
beforeAll(() => {
  // Strapi's restricted-relations visitor asks the global instance.
  global.strapi = {
    auth: {
      verify: async (auth: { scopes?: string[] }, { scope }: { scope: string }) => {
        if (!(auth.scopes ?? []).includes(scope)) throw new Error("Forbidden");
      },
    },
  };
  strapi = strapiWith();
  guardPopulateFilters(strapi);
  guardPopulateFilters(strapi);
});
afterAll(() => {
  global.strapi = before;
});

const answer = async (uid: string, query: Record<string, unknown>, auth: unknown = reader) => {
  try {
    await strapi.contentAPI.validate.query(query, models[uid] as never, { auth });
    return "ok";
  } catch (error) {
    return (error as Error).message;
  }
};
const role = { role: { type: { $eq: "editor" } } };
const secret = { hidden: { title: { $startsWith: "T" } } };

describe("a filter inside a populate", () => {
  it("is refused through a relation to a type the caller may not find, as one outside it is", async () => {
    expect(await answer(ARTICLE, { filters: { writer: role } })).toBe(
      "Invalid key role at writer.role",
    );
    expect(await answer(ARTICLE, { populate: { writer: { filters: role } } })).toBe(
      "Invalid key role at writer.role",
    );
  });
  it.each([
    [{ $or: [{ username: "a" }, role] }],
    [{ $and: [role] }],
    [{ $not: role }],
    [[role]],
    [{ role: 3 }],
    [{ role: { $null: true } }],
    [{ role: { id: { $in: [1, 2] } } }],
  ])("is refused in the form %j", async (filters) => {
    expect(await answer(ARTICLE, { populate: { writer: { filters } } })).toMatch(
      /^Invalid key role/,
    );
  });
  it.each([
    ["a nested populate", ALBUM, { ref: { populate: { writer: { filters: role } } } }],
    ["a filter crossing two relations", ALBUM, { ref: { filters: { writer: role } } }],
    ["a component", ARTICLE, { parts: { filters: secret } }],
    ["a component's own populate", ARTICLE, { parts: { populate: { by: { filters: role } } } }],
    ["a dynamic zone's component", ARTICLE, { zone: { on: { [PART]: { filters: secret } } } }],
    [
      "a dynamic zone's component's populate",
      ARTICLE,
      { zone: { on: { [PART]: { populate: { by: { filters: role } } } } } },
    ],
    ["a relation's filter through a component", ALBUM, { ref: { filters: { parts: secret } } }],
    [
      "a polymorphic relation's fragment",
      ARTICLE,
      { subject: { on: { [ARTICLE]: { filters: { writer: role } } } } },
    ],
    [
      "an attribute named after the keyword",
      ALBUM,
      { filters: { filters: { writer: role } }, ref: true },
    ],
    [
      "a filter on a type with an attribute named after the keyword",
      ARTICLE,
      { album: { filters: { ref: { writer: role } } } },
    ],
  ])("is refused in %s", async (_, uid, populate) => {
    expect(await answer(uid, { populate })).toMatch(/^Invalid key (role|hidden)/);
  });
  it("is left to a caller who may find what it crosses", async () => {
    const all = holding(ARTICLE, ALBUM, USER, ROLE, HIDDEN);
    expect(await answer(ARTICLE, { populate: { writer: { filters: role } } }, all)).toBe("ok");
    expect(await answer(ARTICLE, { populate: { parts: { filters: secret } } }, all)).toBe("ok");
    expect(await answer(ALBUM, { populate: { ref: { filters: { title: "a" } } } })).toBe("ok");
    expect(
      await answer(ALBUM, { populate: { ref: { filters: { writer: { username: "a" } } } } }),
    ).toBe("ok");
  });
  it("is not read into the populate of an attribute named after the keyword", async () => {
    const populate = { filters: { filters: { title: "a" } } };
    expect(await answer(ALBUM, { populate }, holding(ALBUM))).toBe("ok");
  });
  it("answers 400 naming the query and its populate, as Strapi's own refusals do", async () => {
    await expect(
      strapi.contentAPI.validate.query(
        { populate: { writer: { filters: role } } },
        models[ARTICLE] as never,
        { auth: reader },
      ),
    ).rejects.toMatchObject({
      name: "ValidationError",
      details: { source: "query", param: "populate" },
    });
  });
});

describe("a sort inside a populate", () => {
  it.each([
    ["role.name"],
    ["role.name:desc"],
    [["username", "role.name"]],
    [{ role: { name: "asc" } }],
  ])("is refused through a relation to a type the caller may not find: %j", async (sort) => {
    expect(await answer(ARTICLE, { populate: { writer: { sort } } })).toMatch(/^Invalid key role/);
  });
  it("passes on what the caller may find", async () => {
    expect(await answer(ARTICLE, { populate: { writer: { sort: "username" } } })).toBe("ok");
  });
});

describe("a populate without either", () => {
  it.each([
    ["*"],
    ["writer"],
    [["writer", "parts.by"]],
    [{ writer: true }],
    [{ writer: "*" }],
    [undefined],
  ])("passes in the form %j", async (populate) => {
    expect(await answer(ARTICLE, { populate })).toBe("ok");
  });
});

// Strapi's core controllers make an empty `auth` of none, which may find nothing.
describe("a request to a core route open to anyone (auth: false)", () => {
  it("filters and sorts through no relation, inside a populate or outside it", async () => {
    for (const query of [
      { filters: { writer: { username: "a" } } },
      { sort: "hidden.title" },
      { populate: { writer: { filters: role } } },
      { populate: { parts: { filters: secret } } },
      { populate: { parts: { sort: "hidden.title" } } },
    ])
      expect(await answer(ARTICLE, query, {}), JSON.stringify(query)).toMatch(
        /^Invalid key (writer|role|hidden)/,
      );
    expect(await answer(ARTICLE, { populate: { parts: { sort: "label" } } }, {})).toBe("ok");
  });
});

// Code that hands the validator no `auth` (a plugin's action the project opens, its own
// controllers): Strapi leaves the query's own filters unchecked for it, and what a populate filters
// through is refused as to a caller who may find nothing.
describe("a query validated without an auth", () => {
  const unnamed = async (query: Record<string, unknown>, options?: { auth?: unknown }) => {
    try {
      await strapi.contentAPI.validate.query(query, models[ARTICLE] as never, options);
      return "ok";
    } catch (error) {
      return (error as Error).message;
    }
  };
  it.each([[undefined], [{}], [{ auth: null }]])(
    "filters and sorts a populate through no relation (options %j)",
    async (options) => {
      for (const populate of [
        { writer: { filters: role } },
        { writer: { sort: "role.name" } },
        { parts: { filters: secret } },
        { writer: { populate: { role: { filters: { permissions: { action: "x" } } } } } },
      ])
        expect(await unnamed({ populate }, options), JSON.stringify(populate)).toMatch(
          /^Invalid key (role|hidden|permissions)/,
        );
      expect(await unnamed({ populate: { writer: { filters: { username: "a" } } } }, options)).toBe(
        "ok",
      );
    },
  );
  it("is Strapi's outside a populate", async () => {
    expect(await unnamed({ filters: { hidden: { title: "x" } }, sort: "title" })).toBe("ok");
    expect(await unnamed({ populate: "writer" })).toBe("ok");
  });
});
