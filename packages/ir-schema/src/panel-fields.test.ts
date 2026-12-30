import { describe, expect, it } from "vitest";
import { field } from "./fields";
import { irDocument } from "./document";

const parse = (v: unknown) => field.safeParse(v);

describe("a field's help text", () => {
  it("is a sentence the admin shows under the field", () => {
    expect(
      parse({ type: "integer", name: "maxFiles", help: "Blank keeps the default." }).success,
    ).toBe(true);
  });

  it("or a hint, hand-written code that words it when the form opens", () => {
    expect(
      parse({ type: "integer", name: "maxFiles", help: { hint: "MaxFilesHint" } }).success,
    ).toBe(true);
  });

  it("refuses empty help and a hint that is no class name", () => {
    expect(parse({ type: "integer", name: "maxFiles", help: "" }).success).toBe(false);
    expect(parse({ type: "integer", name: "maxFiles", help: { hint: "maxFiles" } }).success).toBe(
      false,
    );
  });
});

describe("an enumeration a host app defines", () => {
  it("names the host's enumeration, and the static method listing the values a form offers", () => {
    expect(
      parse({
        type: "enumeration",
        name: "role",
        values: ["teacher", "student", "admin"],
        source: { enum: "Role", allowedBy: "selfAssignableValues" },
      }).success,
    ).toBe(true);
  });

  it("refuses a source that is no class name, or an allowedBy that is no method name", () => {
    const role = (source: unknown) =>
      parse({ type: "enumeration", name: "role", values: ["teacher"], source }).success;
    expect(role({ enum: "role" })).toBe(false);
    expect(role({ enum: "Role", allowedBy: "Self Assignable" })).toBe(false);
    expect(role({ enum: "Role", labels: true })).toBe(false);
  });
});

describe("a field required while a switch is on", () => {
  it("names the boolean field of its own type that makes it required", () => {
    expect(
      parse({ type: "text", name: "bannerText", requiredWhen: { on: "bannerEnabled" } }).success,
    ).toBe(true);
  });

  it("refuses a name that is no field name", () => {
    expect(
      parse({ type: "text", name: "bannerText", requiredWhen: { on: "Banner" } }).success,
    ).toBe(false);
  });
});

describe("the switch a field is required while on", () => {
  const settings = (on: string) => ({
    version: 1,
    components: [],
    contentTypes: [
      {
        name: "SiteSetting",
        kind: "single",
        fields: [
          { type: "boolean", name: "bannerEnabled" },
          { type: "string", name: "bannerTitle" },
          { type: "text", name: "bannerText", requiredWhen: { on } },
        ],
      },
    ],
  });
  const codes = (v: unknown): unknown[] => {
    const r = irDocument.safeParse(v);
    return r.success
      ? []
      : r.error.issues.map((i) => ("params" in i ? i.params?.irCode : i.message));
  };

  it("is a boolean field of the same type", () => {
    expect(codes(settings("bannerEnabled"))).toEqual([]);
  });

  it("refuses a field the type lacks, one that is no boolean, and the field itself", () => {
    expect(codes(settings("bannerShown"))).toEqual(["required_when_field"]);
    expect(codes(settings("bannerTitle"))).toEqual(["required_when_field"]);
    expect(codes(settings("bannerText"))).toEqual(["required_when_field"]);
  });
});

describe("a field's label", () => {
  it("is the words the admin names it by", () => {
    expect(parse({ type: "integer", name: "maxFiles", label: "Files per teacher" }).success).toBe(
      true,
    );
  });

  it("refuses an empty label", () => {
    expect(parse({ type: "integer", name: "maxFiles", label: "" }).success).toBe(false);
  });
});
