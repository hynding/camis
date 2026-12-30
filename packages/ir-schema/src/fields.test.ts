import { describe, expect, it } from "vitest";
import { field, componentField, fieldApiName, inverseApiName } from "./fields";

const parse = (v: unknown) => field.safeParse(v);

describe("scalar fields", () => {
  it("accepts a color field (a hex color held as text), with a pattern and a default, also in a component", () => {
    expect(
      parse({
        type: "color",
        name: "accent",
        required: true,
        pattern: "^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$",
        default: "#ff0000",
      }).success,
    ).toBe(true);
    expect(componentField.safeParse({ type: "color", name: "background" }).success).toBe(true);
    expect(parse({ type: "color", name: "accent", pattern: "(" }).success).toBe(false);
  });
  it("accepts a blocks field (a rich-text document as a tree of blocks), also in a component", () => {
    expect(parse({ type: "blocks", name: "body", required: true }).success).toBe(true);
    expect(componentField.safeParse({ type: "blocks", name: "bio" }).success).toBe(true);
  });

  it("keeps the editor a source project chose for a field, which targets may show or ignore", () => {
    const rating = {
      type: "integer",
      name: "rating",
      editor: { name: "plugin::stars.rating", options: { max: 5 } },
    };
    expect(parse(rating).data).toEqual(rating);
    expect(componentField.safeParse(rating).success).toBe(true);
    expect(parse({ type: "integer", name: "rating", editor: { name: "" } }).success).toBe(false);
  });

  it("rejects a key its field type does not take, also in a component", () => {
    expect(parse({ type: "string", name: "title", maxBytes: 10 }).success).toBe(false);
    expect(
      parse({
        type: "relation",
        name: "owner",
        relationKind: "manyToOne",
        target: "User",
        cascade: true,
      }).success,
    ).toBe(false);
    expect(componentField.safeParse({ type: "boolean", name: "on", maxLength: 1 }).success).toBe(
      false,
    );
  });

  it("bounds a json field's encoded size in bytes", () => {
    expect(parse({ type: "json", name: "settings", maxBytes: 4096 }).success).toBe(true);
    expect(componentField.safeParse({ type: "json", name: "settings", maxBytes: 1 }).success).toBe(
      true,
    );
    expect(parse({ type: "json", name: "settings", maxBytes: 0 }).success).toBe(false);
    expect(parse({ type: "json", name: "settings", maxBytes: 1.5 }).success).toBe(false);
  });

  it("accepts a string field with constraints", () => {
    expect(parse({ type: "string", name: "title", required: true, maxLength: 200 }).success).toBe(
      true,
    );
  });

  it("rejects minLength > maxLength (S3)", () => {
    expect(parse({ type: "string", name: "title", minLength: 5, maxLength: 2 }).success).toBe(
      false,
    );
  });

  it("accepts an enumeration with values and a member default", () => {
    expect(
      parse({ type: "enumeration", name: "status", values: ["draft", "live"], default: "draft" })
        .success,
    ).toBe(true);
  });

  it("rejects an empty enumeration (S2)", () => {
    expect(parse({ type: "enumeration", name: "status", values: [] }).success).toBe(false);
  });

  it("rejects an enum default that is not a member (S4)", () => {
    expect(
      parse({ type: "enumeration", name: "status", values: ["draft"], default: "live" }).success,
    ).toBe(false);
  });

  it("rejects min > max on a numeric field (S3)", () => {
    expect(parse({ type: "integer", name: "rank", min: 10, max: 1 }).success).toBe(false);
  });

  it("keeps a decimal's precision and scale, also in a component, and none by default", () => {
    const balance = { type: "decimal", name: "balance", precision: 20, scale: 6 };
    expect(parse(balance).data).toEqual(balance);
    expect(componentField.safeParse(balance).data).toEqual(balance);
    expect(parse({ type: "decimal", name: "value" }).data).toEqual({
      type: "decimal",
      name: "value",
    });
    expect(parse({ type: "decimal", name: "whole", precision: 1, scale: 0 }).success).toBe(true);
    expect(parse({ type: "decimal", name: "widest", precision: 65, scale: 30 }).success).toBe(true);
  });

  const decimalIssues = (digits: Record<string, unknown>) =>
    (parse({ type: "decimal", name: "value", ...digits }).error?.issues ?? []).map((issue) => ({
      code: (issue as { params?: { irCode?: string } }).params?.irCode,
      path: issue.path,
    }));

  it("states a decimal's precision and scale together", () => {
    expect(decimalIssues({ precision: 20 })).toEqual([
      { code: "invalid_decimal_digits", path: ["scale"] },
    ]);
    expect(decimalIssues({ scale: 6 })).toEqual([
      { code: "invalid_decimal_digits", path: ["precision"] },
    ]);
  });

  const decimalMessages = (digits: Record<string, unknown>) =>
    (parse({ type: "decimal", name: "value", ...digits }).error?.issues ?? []).map(
      (issue) => issue.message,
    );

  it("says which of precision and scale is missing", () => {
    expect(decimalMessages({ precision: 20 })).toEqual(["precision must be stated with a scale"]);
    expect(decimalMessages({ scale: 6 })).toEqual(["scale must be stated with a precision"]);
  });

  // A default that does not fit fails its migration on MySQL and PostgreSQL.
  it("refuses a default, min or max with more digits before the point than the digits keep", () => {
    expect(decimalIssues({ precision: 5, scale: 2, default: 123456 })).toEqual([
      { code: "invalid_decimal_digits", path: ["default"] },
    ]);
    expect(decimalIssues({ precision: 5, scale: 2, min: -1000 })).toEqual([
      { code: "invalid_decimal_digits", path: ["min"] },
    ]);
    expect(decimalIssues({ precision: 5, scale: 2, max: 1e9 })).toEqual([
      { code: "invalid_decimal_digits", path: ["max"] },
    ]);
    expect(decimalMessages({ precision: 5, scale: 2, default: 123456 })).toEqual([
      "default has 6 digits before the point; precision 5 with scale 2 keeps 3",
    ]);
    expect(decimalMessages({ precision: 4, scale: 4, max: 1 })).toEqual([
      "max has 1 digit before the point; precision 4 with scale 4 keeps 0",
    ]);
  });

  it("refuses a default with more digits after the point than the scale", () => {
    expect(decimalIssues({ precision: 5, scale: 2, default: 1.2345 })).toEqual([
      { code: "invalid_decimal_digits", path: ["default"] },
    ]);
    expect(decimalMessages({ precision: 20, scale: 6, default: 1e-7 })).toEqual([
      "default has 7 digits after the point; scale 6 keeps 6",
    ]);
  });

  it("takes a default, min and max that fit the digits", () => {
    expect(
      decimalIssues({ precision: 5, scale: 2, default: 999.99, min: -999.99, max: 0.001 }),
    ).toEqual([]);
    expect(decimalIssues({ precision: 4, scale: 4, default: 0.1234, min: -0.5, max: 0 })).toEqual(
      [],
    );
    expect(decimalIssues({ precision: 20, scale: 6, default: 1e13 })).toEqual([]);
  });

  it("refuses a scale larger than the precision", () => {
    expect(decimalIssues({ precision: 4, scale: 5 })).toEqual([
      { code: "invalid_decimal_digits", path: ["scale"] },
    ]);
  });

  it("bounds a precision to 1..65 and a scale to 0..30, whole numbers, as MySQL's DECIMAL does", () => {
    expect(decimalIssues({ precision: 0, scale: 0 })).toEqual([
      { code: "invalid_decimal_digits", path: ["precision"] },
    ]);
    expect(decimalIssues({ precision: 66, scale: 2 })).toEqual([
      { code: "invalid_decimal_digits", path: ["precision"] },
    ]);
    expect(decimalIssues({ precision: 20.5, scale: 2 })).toEqual([
      { code: "invalid_decimal_digits", path: ["precision"] },
    ]);
    expect(decimalIssues({ precision: 40, scale: 31 })).toEqual([
      { code: "invalid_decimal_digits", path: ["scale"] },
    ]);
    expect(decimalIssues({ precision: 10, scale: -1 })).toEqual([
      { code: "invalid_decimal_digits", path: ["scale"] },
    ]);
    expect(decimalIssues({ precision: 10, scale: 1.5 })).toEqual([
      { code: "invalid_decimal_digits", path: ["scale"] },
    ]);
  });
});

describe("structural fields", () => {
  it("accepts a relation field", () => {
    expect(
      field.safeParse({
        type: "relation",
        name: "author",
        relationKind: "manyToOne",
        target: "User",
        inverse: "articles",
      }).success,
    ).toBe(true);
  });

  it("accepts a polymorphic relation, to one or many entries of any content type", () => {
    expect(
      field.safeParse({ type: "polymorphicRelation", name: "subjects", many: true }).success,
    ).toBe(true);
    expect(
      field.safeParse({ type: "polymorphicRelation", name: "pinnedTo", many: false }).success,
    ).toBe(true);
    expect(field.safeParse({ type: "polymorphicRelation", name: "subjects" }).success).toBe(false);
  });

  it("accepts a polymorphic inverse: the entries of a target whose polymorphic relation links here", () => {
    expect(
      field.safeParse({
        type: "polymorphicInverse",
        name: "notes",
        target: "Note",
        via: "subjects",
        many: true,
      }).success,
    ).toBe(true);
    expect(
      field.safeParse({ type: "polymorphicInverse", name: "notes", target: "Note", many: true })
        .success,
    ).toBe(false);
  });

  it("keeps polymorphic relations out of components", () => {
    expect(
      componentField.safeParse({ type: "polymorphicRelation", name: "subjects", many: true })
        .success,
    ).toBe(false);
  });

  it("accepts a component field", () => {
    expect(
      field.safeParse({ type: "component", name: "seo", component: "SeoMeta", repeatable: false })
        .success,
    ).toBe(true);
  });

  it("accepts a dynamic zone at field level", () => {
    expect(
      field.safeParse({ type: "dynamicZone", name: "blocks", components: ["Hero"] }).success,
    ).toBe(true);
  });

  it("rejects an empty dynamic zone (S7)", () => {
    expect(field.safeParse({ type: "dynamicZone", name: "blocks", components: [] }).success).toBe(
      false,
    );
  });

  it("componentField rejects a dynamic zone (S6/D6)", () => {
    expect(
      componentField.safeParse({ type: "dynamicZone", name: "blocks", components: ["Hero"] })
        .success,
    ).toBe(false);
  });

  it("componentField accepts a relation", () => {
    expect(
      componentField.safeParse({
        type: "relation",
        name: "author",
        relationKind: "oneToOne",
        target: "User",
      }).success,
    ).toBe(true);
  });
});

describe("typed defaults (S9)", () => {
  it("rejects a boolean field with a string default", () => {
    expect(field.safeParse({ type: "boolean", name: "flag", default: "yes" }).success).toBe(false);
  });
  it("rejects an integer field with a string default", () => {
    expect(field.safeParse({ type: "integer", name: "rank", default: "high" }).success).toBe(false);
  });
});

describe("ai annotation on fields", () => {
  it("accepts ai on a text field", () => {
    const r = field.safeParse({
      type: "text",
      name: "summary",
      ai: { prompt: "Sum {{body}}", trigger: "onCreate" },
    });
    expect(r.success).toBe(true);
  });
  it("accepts ai on string and richText", () => {
    expect(
      field.safeParse({
        type: "string",
        name: "blurb",
        ai: { prompt: "{{title}}", trigger: "onUpdate" },
      }).success,
    ).toBe(true);
    expect(
      field.safeParse({
        type: "richText",
        name: "draft",
        ai: { prompt: "{{title}}", trigger: "onCreateOrUpdate" },
      }).success,
    ).toBe(true);
  });
  it("rejects ai on an email field (email is not an AI field) rather than dropping it", () => {
    const r = field.safeParse({
      type: "email",
      name: "contact",
      ai: { prompt: "{{x}}", trigger: "onCreate" },
    });
    expect(r.success).toBe(false);
  });
});

describe("a field's name on the API", () => {
  it("accepts the name an imported API already uses for the field", () => {
    expect(parse({ type: "string", name: "heroTitle", names: { api: "hero_title" } }).success).toBe(
      true,
    );
  });

  it("rejects an API name no target can use as a key", () => {
    expect(parse({ type: "string", name: "heroTitle", names: { api: "hero title" } }).success).toBe(
      false,
    );
  });

  it("is the field's own name unless the field names another", () => {
    expect(fieldApiName({ type: "string", name: "heroTitle" })).toBe("heroTitle");
    expect(fieldApiName({ type: "string", name: "heroTitle", names: { api: "hero_title" } })).toBe(
      "hero_title",
    );
  });

  it("names the key a relation's inverse goes by on the API, as an imported project sends it", () => {
    const relation = {
      type: "relation" as const,
      name: "author",
      relationKind: "manyToOne" as const,
      target: "Author",
      inverse: "blogPosts",
    };
    expect(field.safeParse({ ...relation, inverseNames: { api: "blog_posts" } }).success).toBe(
      true,
    );
    expect(field.safeParse({ ...relation, inverseNames: { api: "blog posts" } }).success).toBe(
      false,
    );
    expect(inverseApiName(relation)).toBe("blogPosts");
    expect(inverseApiName({ ...relation, inverseNames: { api: "blog_posts" } })).toBe("blog_posts");
  });
});

// A field the server issues and no client sets or changes (#131): writable: false.
describe("writable", () => {
  it("keeps writable: false, which says only the server writes the field", () => {
    const parsed = parse({ type: "string", name: "apiKey", writable: false });
    expect(parsed.success && parsed.data).toEqual({
      type: "string",
      name: "apiKey",
      writable: false,
    });
    expect(parse({ type: "string", name: "apiKey", writable: "no" }).success).toBe(false);
  });

  // #100: a value the client gives once, when the entry is created, and never changes after.
  it('keeps writable: "create", which says a client writes the field only when creating the entry', () => {
    const parsed = parse({ type: "string", name: "serial", writable: "create" });
    expect(parsed.success && parsed.data).toEqual({
      type: "string",
      name: "serial",
      writable: "create",
    });
    expect(parse({ type: "string", name: "serial", writable: "update" }).success).toBe(false);
  });
});

describe("private fields and patterns", () => {
  it("accepts private on any field: kept out of every API answer, still written", () => {
    expect(parse({ type: "string", name: "notes", private: true }).success).toBe(true);
    expect(
      parse({
        type: "relation",
        name: "owner",
        relationKind: "manyToOne",
        target: "User",
        private: true,
      }).success,
    ).toBe(true);
    expect(componentField.safeParse({ type: "integer", name: "cost", private: true }).success).toBe(
      true,
    );
  });

  it("accepts a pattern on text-like fields and uids", () => {
    expect(parse({ type: "string", name: "code", pattern: "^[A-Z]{3}$" }).success).toBe(true);
    expect(parse({ type: "text", name: "notes", pattern: "^\\S" }).success).toBe(true);
    expect(parse({ type: "uid", name: "slug", pattern: "^[a-z-]+$" }).success).toBe(true);
  });

  it("rejects a pattern that is not a regular expression, naming the field's pattern", () => {
    const r = parse({ type: "string", name: "code", pattern: "([a-z" });
    expect(r.success).toBe(false);
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join("."))).toContain("pattern");
  });
});

// #100: what deleting a linked entry does to the entries whose relation holds it.
describe("onDelete", () => {
  it("takes restrict, cascade or setNull on a relation, and nothing else", () => {
    const relation = {
      type: "relation",
      name: "property",
      relationKind: "manyToOne",
      target: "Property",
    };
    for (const onDelete of ["restrict", "cascade", "setNull"])
      expect(parse({ ...relation, onDelete }).success).toBe(true);
    expect(parse({ ...relation, onDelete: "nullify" }).success).toBe(false);
    expect(parse({ type: "string", name: "title", onDelete: "cascade" }).success).toBe(false);
  });
});

describe("includeDeleted", () => {
  it("takes a flag on a relation, and on nothing else", () => {
    const relation = {
      type: "relation",
      name: "question",
      relationKind: "manyToOne",
      target: "Question",
    };
    expect(parse({ ...relation, includeDeleted: true }).success).toBe(true);
    expect(parse({ ...relation, includeDeleted: "yes" }).success).toBe(false);
    expect(parse({ type: "string", name: "title", includeDeleted: true }).success).toBe(false);
  });
});

describe("a media field's MIME types", () => {
  it("takes a list of MIME types, a whole kind as type/*, also in a component", () => {
    const media = { type: "media", name: "scan", mimeTypes: ["application/pdf", "image/*"] };
    expect(parse(media).success).toBe(true);
    expect(componentField.safeParse(media).success).toBe(true);
  });

  it("refuses an empty list, a bare extension, any type at all and a pattern within a name", () => {
    for (const mimeTypes of [
      [],
      ["pdf"],
      [".pdf"],
      ["*/*"],
      ["image/p*"],
      ["Image/PNG"],
      ["image/"],
    ])
      expect(parse({ type: "media", name: "scan", mimeTypes }).success, String(mimeTypes)).toBe(
        false,
      );
  });
});
