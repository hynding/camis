import { describe, expect, it } from "vitest";
import { irField } from "./attributes";

const loc = { contentType: "Article" };

describe("irField — scalars", () => {
  it("reverses casing", () => {
    expect(irField("body", { type: "richtext" }, loc).field).toEqual({
      type: "richText",
      name: "body",
    });
    expect(irField("n", { type: "biginteger" }, loc).field).toEqual({
      type: "bigInteger",
      name: "n",
    });
    expect(irField("at", { type: "datetime" }, loc).field).toEqual({
      type: "dateTime",
      name: "at",
    });
  });
  it("copies constraints", () => {
    expect(irField("title", { type: "string", required: true, maxLength: 200 }, loc).field).toEqual(
      { type: "string", name: "title", required: true, maxLength: 200 },
    );
  });
  it("reverses enumeration", () => {
    expect(
      irField("status", { type: "enumeration", enum: ["draft", "live"], default: "draft" }, loc)
        .field,
    ).toEqual({ type: "enumeration", name: "status", values: ["draft", "live"], default: "draft" });
  });
  it("reverses media, mapping Strapi's plural kinds to the IR's", () => {
    expect(
      irField(
        "cover",
        { type: "media", multiple: true, allowedTypes: ["images", "files", "videos", "audios"] },
        loc,
      ).field,
    ).toEqual({
      type: "media",
      name: "cover",
      multiple: true,
      allowedTypes: ["image", "file", "video", "audio"],
    });
  });
  // Projects generated before the emitter wrote plural kinds carry the singular form.
  it("accepts media kinds already in the IR's singular form", () => {
    expect(irField("cover", { type: "media", allowedTypes: ["image"] }, loc).field).toEqual({
      type: "media",
      name: "cover",
      allowedTypes: ["image"],
    });
  });
  it("reverses uid targetField", () => {
    expect(irField("slug", { type: "uid", targetField: "title" }, loc).field).toEqual({
      type: "uid",
      name: "slug",
      targetField: "title",
    });
  });
  it("returns a gap for an unknown type", () => {
    const r = irField("weird", { type: "something" }, loc);
    expect(r.field).toBeUndefined();
    expect(r.gap?.feature).toBe("something");
  });
  it("maps the color-picker plugin's custom field to a color, keeping its regex", () => {
    expect(
      irField(
        "custom_field_with_default_options",
        {
          type: "customField",
          regex: "^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$",
          customField: "plugin::color-picker.color",
          required: true,
          private: true,
        },
        loc,
      ),
    ).toEqual({
      field: {
        type: "color",
        name: "customFieldWithDefaultOptions",
        names: { api: "custom_field_with_default_options" },
        required: true,
        private: true,
        pattern: "^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$",
      },
    });
  });
  it("reports another plugin's custom field as a customField gap naming it", () => {
    const r = irField("rating", { type: "customField", customField: "plugin::stars.rating" }, loc);
    expect(r.field).toBeUndefined();
    expect(r.gap?.feature).toBe("customField");
    expect(r.gap?.message).toContain("plugin::stars.rating");
    expect(r.gap?.message).toContain("--custom-field plugin::stars.rating=<type>");
  });
  it("imports a custom field as the Strapi type it is named with, keeping its editor", () => {
    const customFields = { "plugin::stars.rating": "integer", "plugin::rich.html": "richtext" };
    expect(
      irField(
        "rating",
        {
          type: "customField",
          customField: "plugin::stars.rating",
          options: { max: 5 },
          required: true,
        },
        loc,
        { customFields },
      ),
    ).toEqual({
      field: {
        type: "integer",
        name: "rating",
        required: true,
        editor: { name: "plugin::stars.rating", options: { max: 5 } },
      },
    });
    expect(
      irField("body", { type: "customField", customField: "plugin::rich.html" }, loc, {
        customFields,
      }).field,
    ).toEqual({ type: "richText", name: "body", editor: { name: "plugin::rich.html" } });
  });
});

describe("irField — relations + components", () => {
  it("maps an owner relation (inversedBy) to a single-declaration IR relation", () => {
    expect(
      irField(
        "author",
        {
          type: "relation",
          relation: "manyToOne",
          target: "api::author.author",
          inversedBy: "articles",
        },
        loc,
      ).field,
    ).toEqual({
      type: "relation",
      name: "author",
      relationKind: "manyToOne",
      target: "Author",
      inverse: "articles",
    });
  });
  it("maps a plain (unidirectional) relation without inverse", () => {
    expect(
      irField("owner", { type: "relation", relation: "oneToOne", target: "api::user.user" }, loc)
        .field,
    ).toEqual({ type: "relation", name: "owner", relationKind: "oneToOne", target: "User" });
  });
  it("keeps a relation's required, which strictRelations enforces", () => {
    expect(
      irField(
        "venue",
        { type: "relation", relation: "manyToOne", target: "api::genre.genre", required: true },
        loc,
      ).field,
    ).toEqual({
      type: "relation",
      name: "venue",
      relationKind: "manyToOne",
      target: "Genre",
      required: true,
    });
  });
  it("skips the synthesized inverse side (mappedBy)", () => {
    const r = irField(
      "articles",
      {
        type: "relation",
        relation: "oneToMany",
        target: "api::article.article",
        mappedBy: "author",
      },
      loc,
    );
    expect(r.skip).toBe(true);
    expect(r.field).toBeUndefined();
  });
  it("maps a component ref back to the IR component name", () => {
    expect(
      irField("seo", { type: "component", component: "shared.seo-meta", repeatable: false }, loc)
        .field,
    ).toEqual({ type: "component", name: "seo", component: "SeoMeta", repeatable: false });
  });
});

describe("irField — plugin relation targets", () => {
  it("maps a plugin::users-permissions.user relation to the builtin User target", () => {
    const r = irField(
      "owner",
      { type: "relation", relation: "manyToOne", target: "plugin::users-permissions.user" },
      loc,
    );
    expect(r.field).toEqual({
      type: "relation",
      name: "owner",
      relationKind: "manyToOne",
      target: "User",
    });
    expect(r.builtinUser).toBe(true);
  });

  it("reports other plugin:: relation targets as downgrade gaps", () => {
    const r = irField(
      "file",
      { type: "relation", relation: "oneToOne", target: "plugin::upload.file" },
      loc,
    );
    expect(r.field).toBeUndefined();
    expect(r.gap?.severity).toBe("downgrade");
    expect(r.gap?.feature).toBe("pluginRelation");
  });
});

describe("irField — what strapi-php projects carry", () => {
  it("camelCases a snake_case attribute, keeping its name on the API", () => {
    expect(irField("hero_title", { type: "string", required: true }, loc).field).toEqual({
      type: "string",
      name: "heroTitle",
      names: { api: "hero_title" },
      required: true,
    });
  });
  it("camelCases the field a uid is made from", () => {
    expect(irField("slug", { type: "uid", targetField: "hero_title" }, loc).field).toEqual({
      type: "uid",
      name: "slug",
      targetField: "heroTitle",
    });
  });
  it("camelCases a relation's inverse, keeping the key it goes by on the API", () => {
    const r = irField(
      "author",
      {
        type: "relation",
        relation: "manyToOne",
        target: "api::author.author",
        inversedBy: "blog_posts",
      },
      loc,
    );
    expect(r.field).toEqual({
      type: "relation",
      name: "author",
      relationKind: "manyToOne",
      target: "Author",
      inverse: "blogPosts",
      inverseNames: { api: "blog_posts" },
    });
    expect(r.gap).toBeUndefined();
  });
  it("maps a dynamic zone to its IR components", () => {
    expect(
      irField(
        "blocks",
        { type: "dynamiczone", components: ["shared.hero", "content.seo-meta"] },
        loc,
      ).field,
    ).toEqual({ type: "dynamicZone", name: "blocks", components: ["Hero", "SeoMeta"] });
  });
  it("maps morphToOne and morphToMany to a polymorphic relation", () => {
    expect(irField("morph_to_many", { type: "relation", relation: "morphToMany" }, loc)).toEqual({
      field: {
        type: "polymorphicRelation",
        name: "morphToMany",
        names: { api: "morph_to_many" },
        many: true,
      },
    });
    // Strapi's own column names for a morphToOne are its storage, not the field's meaning.
    const taggable = {
      type: "relation",
      relation: "morphToOne",
      private: true,
      morphColumn: {
        typeColumn: { name: "taggable_type" },
        idColumn: { name: "taggable_id", referencedColumn: "id" },
      },
    };
    expect(irField("taggable", taggable, loc).field).toEqual({
      type: "polymorphicRelation",
      name: "taggable",
      many: false,
      private: true,
    });
  });
  it("maps morphOne and morphMany to a polymorphic inverse of the target's relation", () => {
    expect(
      irField(
        "morph_one",
        { type: "relation", relation: "morphOne", target: "api::tag.tag", morphBy: "taggable" },
        loc,
      ).field,
    ).toEqual({
      type: "polymorphicInverse",
      name: "morphOne",
      names: { api: "morph_one" },
      target: "Tag",
      via: "taggable",
      many: false,
    });
    expect(
      irField(
        "notes",
        {
          type: "relation",
          relation: "morphMany",
          target: "api::note.note",
          morphBy: "pinned_to",
        },
        loc,
      ).field,
    ).toEqual({
      type: "polymorphicInverse",
      name: "notes",
      target: "Note",
      via: "pinnedTo",
      viaNames: { api: "pinned_to" },
      many: true,
    });
  });
  it("reports a polymorphic inverse of a plugin type, or of no field, as a downgrade gap", () => {
    const file = irField(
      "files",
      {
        type: "relation",
        relation: "morphMany",
        target: "plugin::upload.file",
        morphBy: "related",
      },
      loc,
    );
    expect(file.field).toBeUndefined();
    expect(file.gap).toMatchObject({ feature: "pluginRelation", severity: "downgrade" });
    const loose = irField(
      "notes",
      { type: "relation", relation: "morphMany", target: "api::note.note" },
      loc,
    );
    expect(loose.field).toBeUndefined();
    expect(loose.gap).toMatchObject({
      feature: "morphRelation",
      severity: "downgrade",
      message: `polymorphic relation "notes" (morphMany) names no morphBy field; skipped.`,
    });
  });
});

// Strapi sets a non-writable attribute itself and refuses it in a content API body; the IR holds
// that for a content type's own scalar field, and an import says what it could not keep.
describe("irField — writable", () => {
  it("keeps writable: false on a scalar", () => {
    expect(irField("apiKey", { type: "string", writable: false }, loc).field).toEqual({
      type: "string",
      name: "apiKey",
      writable: false,
    });
    expect(irField("name", { type: "string", writable: true }, loc).field).toEqual({
      type: "string",
      name: "name",
    });
  });

  it("reports writable: false on a relation, which it imports writable", () => {
    const imported = irField(
      "owner",
      { type: "relation", relation: "manyToOne", target: "api::author.author", writable: false },
      loc,
    );
    expect(imported.field).not.toHaveProperty("writable");
    expect(imported.gap).toMatchObject({
      feature: "serverOwnedField",
      location: { contentType: "Article", field: "owner" },
      severity: "downgrade",
    });
  });
});

describe("irField — private and regex", () => {
  it("keeps private on a scalar, a relation and a component", () => {
    expect(irField("notes", { type: "text", private: true }, loc).field).toEqual({
      type: "text",
      name: "notes",
      private: true,
    });
    expect(
      irField(
        "owner",
        { type: "relation", relation: "manyToOne", target: "api::author.author", private: true },
        loc,
      ).field,
    ).toMatchObject({ type: "relation", name: "owner", private: true });
    expect(
      irField(
        "seo",
        { type: "component", component: "shared.seo", repeatable: false, private: true },
        loc,
      ).field,
    ).toMatchObject({ type: "component", name: "seo", private: true });
  });

  it("keeps a regex as the field's pattern", () => {
    expect(irField("code", { type: "string", regex: "^[A-Z]{3}$" }, loc).field).toEqual({
      type: "string",
      name: "code",
      pattern: "^[A-Z]{3}$",
    });
  });

  it("reports a regex that is not one JavaScript can read, instead of dropping it silently", () => {
    const r = irField("code", { type: "string", regex: "(?<!x" }, loc);
    expect(r.field).toEqual({ type: "string", name: "code" });
    expect(r.gap?.feature).toBe("fieldPattern");
  });
});

describe("irField — decimal digits", () => {
  it("reads a decimal's digits from Strapi's column settings", () => {
    const r = irField(
      "balance",
      { type: "decimal", column: { type: "decimal", args: [20, 6] } },
      loc,
    );
    expect(r).toEqual({ field: { type: "decimal", name: "balance", precision: 20, scale: 6 } });
  });

  it("imports a decimal without column settings as one stating no digits", () => {
    expect(irField("fee", { type: "decimal" }, loc)).toEqual({
      field: { type: "decimal", name: "fee" },
    });
  });

  it("reports column settings that are not digits a database takes, instead of dropping them silently", () => {
    for (const column of [
      { type: "decimal", args: [70, 6] },
      { type: "decimal", args: [4, 5] },
      { type: "decimal", args: [20] },
      { type: "double" },
      { type: "decimal", args: [20, 6], unsigned: true },
    ]) {
      expect(irField("balance", { type: "decimal", column }, loc), JSON.stringify(column)).toEqual({
        field: { type: "decimal", name: "balance" },
        gap: {
          feature: "decimalColumn",
          location: { contentType: "Article", field: "balance" },
          severity: "downgrade",
          message: `the column settings of "balance" (${JSON.stringify(column)}) are not a decimal's digits camis keeps (precision 1 to 65, scale 0 to 30 and at most the precision); the field is imported without them.`,
        },
      });
    }
  });
});
