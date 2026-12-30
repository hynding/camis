import { TRIM_VECTORS } from "@camis/adapter-kernel";
import { describe, expect, it } from "vitest";
import { trimTexts, type TrimStrapi } from "./trim";

type Values = Record<string, unknown>;
type Context = { uid: string; params: { data?: unknown; [param: string]: unknown } };
type Middleware = (ctx: Context, next: () => unknown) => unknown;

const NOTE = "api::note.note";
const OTHER = "api::other.other";
const TRIMMED = { [NOTE]: ["title"], "content.link": ["label"] };

const MODELS: Record<string, { attributes: Record<string, { type: string; component?: string }> }> =
  {
    [NOTE]: {
      attributes: {
        title: { type: "string" },
        plain: { type: "string" },
        meta: { type: "json" },
        link: { type: "component", component: "content.link" },
        card: { type: "component", component: "content.card" },
        blocks: { type: "dynamiczone" },
      },
    },
    "content.link": { attributes: { label: { type: "string" }, url: { type: "string" } } },
    "content.card": {
      attributes: {
        title: { type: "string" },
        links: { type: "component", component: "content.link" },
      },
    },
  };

/** A Strapi, and what its document service and content API controllers were given. */
const strapiWith = () => {
  const middlewares: Middleware[] = [];
  const written: unknown[] = [];
  const core = {
    async create(ctx: { request: { body?: Values } }) {
      written.push(ctx.request.body);
      return "created";
    },
    async find() {
      return "found";
    },
  };
  const services: Record<string, object> = {
    "plugin::content-manager.data-mapper": {
      toDto: ({ uid, attributes }: Values) => ({ uid, attributes }),
      other: () => "other",
    },
  };
  const controllers: Record<string, object> = { [NOTE]: Object.create(core) as object };
  trimTexts(
    {
      getModel: (uid: string) => MODELS[uid],
      documents: { use: (middleware: Middleware) => middlewares.push(middleware) },
      get: (name: string) => ({
        extend: (uid: string, wrap: (current: Values) => object) => {
          const held = name === "services" ? services : controllers;
          held[uid] = wrap(held[uid] as Values);
        },
      }),
    } as unknown as TrimStrapi,
    TRIMMED,
    [NOTE],
  );
  return {
    written,
    mapper: services["plugin::content-manager.data-mapper"] as {
      toDto(model: unknown): unknown;
      other(): string;
    },
    /** The data the document service itself is left with. */
    write: (uid: string, data: unknown): unknown => {
      const ctx: Context = { uid, params: { data, locale: "en" } };
      let reached: Context["params"] | undefined;
      middlewares[0]!(ctx, () => (reached = ctx.params));
      expect(reached?.locale).toBe("en");
      return reached?.data;
    },
    api: controllers[NOTE] as Record<"create" | "find", (ctx: unknown) => Promise<unknown>>,
  };
};

describe("a trimmed text in Strapi's document service", () => {
  it("keeps of each vector what every target keeps", () => {
    const { write } = strapiWith();
    for (const { given, kept } of TRIM_VECTORS)
      expect(write(NOTE, { title: given })).toEqual({ title: kept });
  });

  it("is trimmed alone: no other attribute, no other value", () => {
    const { write } = strapiWith();
    const data = { title: 5, plain: " a ", meta: { title: " a " }, link: null, card: { id: 3 } };
    expect(write(NOTE, data)).toEqual(data);
    expect(write(NOTE, {})).toEqual({});
    expect(write(NOTE, undefined)).toBeUndefined();
    expect(write(OTHER, { title: " a " })).toEqual({ title: " a " });
  });

  it("is trimmed in components and dynamic zones, however deep", () => {
    const { write } = strapiWith();
    expect(
      write(NOTE, {
        link: { id: 1, label: " a ", url: " u " },
        card: { title: " c ", links: [{ label: " b " }, { label: "  " }] },
        blocks: [
          { __component: "content.link", label: "\u200bd " },
          { __component: "content.card", title: " e ", links: [{ label: "f\u00a0" }] },
        ],
      }),
    ).toEqual({
      link: { id: 1, label: "a", url: " u " },
      card: { title: " c ", links: [{ label: "b" }, { label: null }] },
      blocks: [
        { __component: "content.link", label: "d" },
        { __component: "content.card", title: " e ", links: [{ label: "f" }] },
      ],
    });
  });

  it("leaves the caller's own object as it was", () => {
    const { write } = strapiWith();
    const data = { title: " a " };
    write(NOTE, data);
    expect(data).toEqual({ title: " a " });
  });
});

describe("a trimmed text in a content API body", () => {
  it("is trimmed before the controller, so a condition reads what will be stored", async () => {
    const { api, written } = strapiWith();
    await expect(
      api.create({ request: { body: { data: { title: " a ", plain: " b " } } } }),
    ).resolves.toBe("created");
    expect(written).toEqual([{ data: { title: "a", plain: " b " } }]);
    // A body with no data is Strapi's to refuse.
    await api.create({ request: {} });
    expect(written[1]).toBeUndefined();
    await expect(api.find({})).resolves.toBe("found");
    // Its own, or users-permissions deletes the action's permissions at the next boot.
    expect(Object.keys(api).sort()).toEqual(["create", "find"]);
  });
});

describe("a trimmed text in Strapi's admin form", () => {
  it("is given no check to run on it as typed that white space at its ends could fail", () => {
    const { mapper } = strapiWith();
    const checks = { required: true, minLength: 2, maxLength: 5, regex: "^a+$" };
    expect(
      mapper.toDto({
        uid: NOTE,
        attributes: { title: { type: "string", ...checks }, plain: { type: "string", ...checks } },
      }),
    ).toEqual({
      uid: NOTE,
      attributes: {
        title: { type: "string", required: true, minLength: 2 },
        plain: { type: "string", ...checks },
      },
    });
    // The form holds a uid that states no expression to Strapi's own.
    const link = { uid: "content.link", attributes: { label: { type: "uid" } } };
    const described = mapper.toDto(link) as typeof link & {
      attributes: { label: { regex: string } };
    };
    const { regex } = described.attributes.label;
    expect(regex).toBeTypeOf("string");
    expect(new RegExp(regex).test(" a\n")).toBe(true);
    const other = { uid: OTHER, attributes: { title: { type: "string", ...checks } } };
    expect(mapper.toDto(other)).toEqual(other);
    expect(mapper.other()).toBe("other");
  });
});
