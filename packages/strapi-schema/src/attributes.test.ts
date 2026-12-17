import { describe, expect, it } from "vitest";
import type { Field } from "@camis/ir-schema";
import { toAttribute, toAttributes } from "./attributes";

describe("toAttribute — scalars", () => {
  it("maps a string with constraints", () => {
    const f: Field = { type: "string", name: "title", required: true, maxLength: 200 };
    expect(toAttribute(f)).toEqual({ type: "string", required: true, maxLength: 200 });
  });

  it("lowercases richText/bigInteger/dateTime to Strapi casing", () => {
    expect(toAttribute({ type: "richText", name: "body" })).toEqual({ type: "richtext" });
    expect(toAttribute({ type: "bigInteger", name: "n" })).toEqual({ type: "biginteger" });
    expect(toAttribute({ type: "dateTime", name: "at" })).toEqual({ type: "datetime" });
  });

  it("maps blocks to Strapi's blocks attribute", () => {
    expect(toAttribute({ type: "blocks", name: "body", required: true })).toEqual({
      type: "blocks",
      required: true,
    });
  });

  it("maps enumeration values to enum", () => {
    expect(
      toAttribute({
        type: "enumeration",
        name: "status",
        values: ["draft", "live"],
        default: "draft",
      }),
    ).toEqual({ type: "enumeration", enum: ["draft", "live"], default: "draft" });
  });

  it("omits absent constraints (no undefined keys)", () => {
    expect(toAttribute({ type: "boolean", name: "flag" })).toEqual({ type: "boolean" });
  });
});

describe("toAttribute — decimal digits", () => {
  it("leaves a decimal stating no digits to Strapi's decimal(10, 2)", () => {
    expect(toAttribute({ type: "decimal", name: "fee" } as Field)).toEqual({ type: "decimal" });
  });
  // Strapi 5.48's database layer builds a scalar's column from its type, then lays the
  // attribute's `column` over it: its type and args are the column's.
  it("gives a decimal's column its digits through Strapi's column settings", () => {
    expect(
      toAttribute({ type: "decimal", name: "balance", precision: 20, scale: 6 } as Field),
    ).toEqual({ type: "decimal", column: { type: "decimal", args: [20, 6] } });
  });
});

describe("toAttribute — relations", () => {
  it("maps a relation with an inverse to the api:: target uid + inversedBy", () => {
    expect(
      toAttribute({
        type: "relation",
        name: "author",
        relationKind: "manyToOne",
        target: "Author",
        inverse: "articles",
      }),
    ).toEqual({
      type: "relation",
      relation: "manyToOne",
      target: "api::author.author",
      inversedBy: "articles",
    });
  });

  it("names the inverse by its API name, as the imported project did", () => {
    expect(
      toAttribute({
        type: "relation",
        name: "author",
        relationKind: "manyToOne",
        target: "Author",
        inverse: "blogPosts",
        inverseNames: { api: "blog_posts" },
      }),
    ).toMatchObject({ inversedBy: "blog_posts" });
  });

  it("omits inversedBy for a unidirectional relation", () => {
    expect(
      toAttribute({ type: "relation", name: "owner", relationKind: "oneToOne", target: "User" }),
    ).toEqual({ type: "relation", relation: "oneToOne", target: "api::user.user" });
  });

  it("keeps a required relation required, which strictRelations enforces", () => {
    expect(
      toAttribute({
        type: "relation",
        name: "venue",
        relationKind: "manyToOne",
        target: "Genre",
        required: true,
      }),
    ).toEqual({
      type: "relation",
      relation: "manyToOne",
      target: "api::genre.genre",
      required: true,
    });
  });
});

describe("toAttribute — uid targetField", () => {
  it("copies uid.targetField to the Strapi attribute", () => {
    expect(toAttribute({ type: "uid", name: "slug", targetField: "title" })).toEqual({
      type: "uid",
      targetField: "title",
    });
  });
});

describe("toAttribute — media", () => {
  // Strapi's content-type builder only accepts the plural media kinds.
  it("carries multiple and allowedTypes in Strapi's plural form", () => {
    expect(
      toAttribute({
        type: "media",
        name: "cover",
        multiple: true,
        allowedTypes: ["image", "video", "audio", "file"],
      }),
    ).toEqual({
      type: "media",
      multiple: true,
      allowedTypes: ["images", "videos", "audios", "files"],
    });
  });
});

describe("toAttributes — dynamicZone", () => {
  it("writes a dynamic zone with its components' uids", () => {
    const attrs = toAttributes(
      [
        { type: "string", name: "title" },
        { type: "dynamicZone", name: "blocks", components: ["Hero", "Quote"] },
      ],
      new Set(),
      new Map([["Quote", "content.quote"]]),
    );
    expect(attrs.blocks).toEqual({
      type: "dynamiczone",
      components: ["shared.hero", "content.quote"],
    });
  });
});

describe("toAttributes — API names", () => {
  it("keys an attribute by the name the field goes by on the API", () => {
    const attrs = toAttributes([
      { type: "string", name: "heroTitle", names: { api: "hero_title" } },
    ]);
    expect(Object.keys(attrs)).toEqual(["hero_title"]);
  });
});

describe("toAttribute — component", () => {
  it("falls back to the shared category when the component declares no group", () => {
    expect(
      toAttribute({ type: "component", name: "seo", component: "SeoMeta", repeatable: false }),
    ).toEqual({ type: "component", component: "shared.seo-meta", repeatable: false });
  });

  // The uid's category is the folder the component file is written to. Hardcoding "shared" while
  // `names.group` moves the file elsewhere emits a reference to a component that does not exist,
  // and Strapi refuses to boot on it.
  it("uses the referenced component's own category", () => {
    expect(
      toAttribute(
        { type: "component", name: "amount", component: "Money", repeatable: false },
        new Set(),
        new Map([["Money", "finance.money"]]),
      ),
    ).toEqual({ type: "component", component: "finance.money", repeatable: false });
  });
});

describe("toAttributes", () => {
  it("builds an ordered attributes object keyed by field name", () => {
    const attrs = toAttributes([
      { type: "string", name: "title" },
      { type: "boolean", name: "flag" },
    ]);
    expect(Object.keys(attrs)).toEqual(["title", "flag"]);
    expect(attrs.title).toEqual({ type: "string" });
  });
});

// Strapi refuses a non-writable attribute in a content API body (Invalid key) and sets it itself.
describe("toAttribute — writable", () => {
  it("writes writable: false on a field the server owns, and nothing on any other", () => {
    expect(toAttribute({ type: "string", name: "apiKey", writable: false })).toEqual({
      type: "string",
      writable: false,
    });
    expect(toAttribute({ type: "string", name: "name", writable: true })).toEqual({
      type: "string",
    });
  });
});

describe("toAttribute — private and regex", () => {
  it("writes private on a scalar, a relation and a component", () => {
    expect(toAttribute({ type: "string", name: "notes", private: true })).toEqual({
      type: "string",
      private: true,
    });
    expect(
      toAttribute({
        type: "relation",
        name: "owner",
        relationKind: "manyToOne",
        target: "Author",
        private: true,
      }),
    ).toEqual({
      type: "relation",
      relation: "manyToOne",
      target: "api::author.author",
      private: true,
    });
    expect(
      toAttribute({
        type: "component",
        name: "seo",
        component: "Seo",
        repeatable: false,
        private: true,
      }),
    ).toEqual({ type: "component", component: "shared.seo", repeatable: false, private: true });
  });

  it("writes a pattern as Strapi's regex", () => {
    expect(toAttribute({ type: "string", name: "code", pattern: "^[A-Z]{3}$" })).toEqual({
      type: "string",
      regex: "^[A-Z]{3}$",
    });
  });
});

describe("toAttribute — color", () => {
  it("writes a color as the color-picker plugin's custom field, with its regex and default", () => {
    expect(
      toAttribute({
        type: "color",
        name: "accent",
        required: true,
        pattern: "^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$",
        default: "#ff0000",
      }),
    ).toEqual({
      type: "customField",
      customField: "plugin::color-picker.color",
      required: true,
      default: "#ff0000",
      regex: "^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$",
    });
  });
});

describe("toAttribute — custom fields", () => {
  it("writes a field with an editor as that custom field, with its options", () => {
    expect(
      toAttribute({
        type: "integer",
        name: "rating",
        required: true,
        max: 5,
        editor: { name: "plugin::stars.rating", options: { stars: 5 } },
      }),
    ).toEqual({
      type: "customField",
      customField: "plugin::stars.rating",
      options: { stars: 5 },
      required: true,
      max: 5,
    });
  });
});

describe("toAttribute — polymorphic relations", () => {
  it("writes a polymorphic relation as morphToOne or morphToMany", () => {
    expect(toAttribute({ type: "polymorphicRelation", name: "subjects", many: true })).toEqual({
      type: "relation",
      relation: "morphToMany",
    });
    expect(
      toAttribute({ type: "polymorphicRelation", name: "pinnedTo", many: false, private: true }),
    ).toEqual({ type: "relation", relation: "morphToOne", private: true });
  });

  it("writes a polymorphic inverse as morphOne or morphMany, by the target's API key", () => {
    expect(
      toAttribute({
        type: "polymorphicInverse",
        name: "notes",
        target: "Note",
        via: "pinnedTo",
        viaNames: { api: "pinned_to" },
        many: true,
      }),
    ).toEqual({
      type: "relation",
      relation: "morphMany",
      target: "api::note.note",
      morphBy: "pinned_to",
    });
    expect(
      toAttribute({
        type: "polymorphicInverse",
        name: "pin",
        target: "Note",
        via: "subjects",
        many: false,
      }),
    ).toEqual({
      type: "relation",
      relation: "morphOne",
      target: "api::note.note",
      morphBy: "subjects",
    });
  });
});
