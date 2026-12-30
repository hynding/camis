import { describe, expect, it } from "vitest";
import { field as fieldSchema, isTrimmed } from "./index";

describe("a text stated as trimmed (trim: true)", () => {
  it.each(["string", "text", "email", "uid"])("is a %s's to state", (type) => {
    const field = fieldSchema.parse({ type, name: "title", trim: true });
    expect(isTrimmed(field)).toBe(true);
    expect(isTrimmed(fieldSchema.parse({ type, name: "title", trim: false }))).toBe(false);
    expect(isTrimmed(fieldSchema.parse({ type, name: "title" }))).toBe(false);
  });

  it.each([
    { type: "richText", name: "body" },
    { type: "integer", name: "count" },
    { type: "boolean", name: "done" },
    { type: "json", name: "data" },
  ])("is refused on a $type, whose value is no plain text", (field) => {
    expect(fieldSchema.safeParse(field).success).toBe(true);
    expect(fieldSchema.safeParse({ ...field, trim: true }).success).toBe(false);
  });
});
