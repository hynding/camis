import { describe, expect, it } from "vitest";
import { field } from "./fields";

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
