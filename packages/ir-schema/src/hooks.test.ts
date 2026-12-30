import { describe, expect, it } from "vitest";
import { endpoint, hook } from "./hooks";

describe("hook schema", () => {
  it("accepts a typed onPublish hook", () => {
    const r = hook.safeParse({
      name: "TransformTitle",
      trigger: "onPublish",
      contentType: "Article",
      input: [{ name: "title", type: "string" }],
      output: [{ name: "title", type: "string" }],
    });
    expect(r.success).toBe(true);
  });
  it("rejects a non-scalar shape type", () => {
    expect(
      hook.safeParse({
        name: "H",
        trigger: "onPublish",
        contentType: "Article",
        input: [{ name: "x", type: "relation" }],
        output: [{ name: "x", type: "string" }],
      }).success,
    ).toBe(false);
  });
  it("rejects an unknown trigger and empty shapes", () => {
    expect(
      hook.safeParse({
        name: "H",
        trigger: "onDelete",
        contentType: "Article",
        input: [{ name: "x", type: "string" }],
        output: [{ name: "x", type: "string" }],
      }).success,
    ).toBe(false);
    expect(
      hook.safeParse({
        name: "H",
        trigger: "onPublish",
        contentType: "Article",
        input: [],
        output: [{ name: "x", type: "string" }],
      }).success,
    ).toBe(false);
  });
});

describe("an endpoint's throttle per account", () => {
  const parse = (throttle: unknown) =>
    endpoint.safeParse({
      name: "Pin",
      contentType: "Memo",
      method: "POST",
      path: "/memos/pin",
      throttle,
    });

  it("counts per address unless it says per account", () => {
    expect(parse({ perMinute: 60 }).success).toBe(true);
    expect(parse({ perMinute: 60, per: "account" }).success).toBe(true);
    expect(parse({ perMinute: 60, per: "address" }).success).toBe(true);
    expect(parse({ perMinute: 60, per: "user" }).success).toBe(false);
  });
});
