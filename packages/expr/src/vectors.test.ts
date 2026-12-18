import { describe, expect, it } from "vitest";
import { expression } from "./ast";
import { vectors } from "./vectors";

describe("vectors", () => {
  it("every vector's expr is a valid Expression", () => {
    for (const v of vectors) expect(expression.safeParse(v.expr).success).toBe(true);
  });
  it("covers every operator and every error code", () => {
    const kinds = new Set(vectors.map((v) => v.expr.kind));
    for (const k of [
      "lit",
      "var",
      "eq",
      "ne",
      "lt",
      "lte",
      "gt",
      "gte",
      "add",
      "sub",
      "mul",
      "div",
      "and",
      "or",
      "not",
      "call",
    ]) {
      expect(kinds.has(k as never)).toBe(true);
    }
    const errors = new Set(
      vectors.filter((v) => !v.expect.ok).map((v) => (v.expect.ok ? "" : v.expect.error)),
    );
    for (const e of ["TYPE_MISMATCH", "DIV_BY_ZERO", "UNKNOWN_VAR"])
      expect(errors.has(e as never)).toBe(true);
  });
  // record.<relation>.<field> is bound only where the relation holds an entry: an absent one leaves
  // it unbound, so every comparison with it errors and a grant reading it denies.
  it("covers a relation path bound, bound to null and unbound", () => {
    const paths = vectors.filter((v) => JSON.stringify(v.expr).includes("record.property.ownerId"));
    const bound = paths.filter((v) => "record.property.ownerId" in v.data);
    expect(bound.some((v) => v.data["record.property.ownerId"] === null)).toBe(true);
    expect(bound.some((v) => v.data["record.property.ownerId"] !== null)).toBe(true);
    const unbound = paths.filter((v) => !("record.property.ownerId" in v.data));
    expect(new Set(unbound.map((v) => v.expr.kind))).toEqual(new Set(["eq", "ne", "or", "call"]));
  });
});
