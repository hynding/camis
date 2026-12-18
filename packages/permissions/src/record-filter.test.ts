import { describe, expect, it } from "vitest";
import type { Expression } from "@camis/expr";
import type { ContentType, FieldType } from "@camis/ir-schema";
import { recordEquality, recordVariables, toRecordFilter, USER_VARIABLES } from "./record-filter";

const v = (name: string): Expression => ({ kind: "var", name });
const lit = (value: string | number | boolean | null): Expression => ({ kind: "lit", value });
const eq = (left: Expression, right: Expression): Expression => ({ kind: "eq", left, right });

const note: ContentType = {
  name: "Note",
  kind: "collection",
  fields: [
    { type: "string", name: "title" },
    { type: "integer", name: "rank" },
    { type: "boolean", name: "pinned" },
    { type: "json", name: "extra" },
    { type: "media", name: "cover" },
    { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
    { type: "relation", name: "editors", relationKind: "manyToMany", target: "User" },
    { type: "relation", name: "profile", relationKind: "oneToOne", target: "Profile" },
  ],
} as ContentType;

const variables = recordVariables(note);
const typeOf = (name: string): FieldType | undefined => variables.get(name)?.type;
const everyUser = Object.keys(USER_VARIABLES);

describe("recordVariables", () => {
  it("names each scalar field record.<field> and each owning relation record.<relation>Id", () => {
    expect([...variables.keys()].sort()).toEqual([
      "record.ownerId",
      "record.pinned",
      "record.profileId",
      "record.rank",
      "record.title",
    ]);
    expect(variables.get("record.ownerId")).toEqual({
      field: "owner",
      relation: true,
      type: "integer",
    });
    expect(variables.get("record.title")).toEqual({
      field: "title",
      relation: false,
      type: "string",
    });
  });
  it("drops a name two fields claim, rather than let one silently win", () => {
    const contested = {
      ...note,
      fields: [
        { type: "integer", name: "ownerId" },
        { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
      ],
    } as ContentType;
    expect(recordVariables(contested).has("record.ownerId")).toBe(false);
  });
});

describe("recordEquality", () => {
  it("takes record.<field> == literal in either operand order", () => {
    const expected = { variable: "record.title", value: { kind: "literal", value: "x" } };
    expect(recordEquality(eq(v("record.title"), lit("x")), typeOf, everyUser)).toEqual(expected);
    expect(recordEquality(eq(lit("x"), v("record.title")), typeOf, everyUser)).toEqual(expected);
  });
  it("takes record.<relation>Id == user.id", () => {
    expect(recordEquality(eq(v("record.ownerId"), v("user.id")), typeOf, everyUser)).toEqual({
      variable: "record.ownerId",
      value: { kind: "user", variable: "user.id" },
    });
  });
  it("takes a null literal against any field", () => {
    expect(recordEquality(eq(v("record.rank"), lit(null)), typeOf, everyUser)).not.toBeNull();
  });
  it("refuses an equality Ring 1 would answer with a type mismatch", () => {
    expect(recordEquality(eq(v("record.title"), lit(5)), typeOf, everyUser)).toBeNull();
    expect(recordEquality(eq(v("record.pinned"), lit("yes")), typeOf, everyUser)).toBeNull();
    expect(recordEquality(eq(v("record.title"), v("user.id")), typeOf, everyUser)).toBeNull();
    expect(recordEquality(eq(v("record.rank"), v("user.email")), typeOf, everyUser)).toBeNull();
  });
  it("takes only the user variables the caller names", () => {
    expect(
      recordEquality(eq(v("record.title"), v("user.email")), typeOf, everyUser),
    ).not.toBeNull();
    expect(recordEquality(eq(v("record.title"), v("user.email")), typeOf, ["user.id"])).toBeNull();
  });
  it("refuses record against record, literal against literal, and unknown variables", () => {
    expect(recordEquality(eq(v("record.rank"), v("record.rank")), typeOf, everyUser)).toBeNull();
    expect(recordEquality(eq(lit(1), lit(1)), typeOf, everyUser)).toBeNull();
    expect(recordEquality(eq(v("record.nope"), lit(1)), typeOf, everyUser)).toBeNull();
    expect(recordEquality(eq(v("record.editorsId"), v("user.id")), typeOf, everyUser)).toBeNull();
  });
  it("refuses anything but an equality", () => {
    const ne: Expression = { kind: "ne", left: v("record.rank"), right: lit(1) };
    expect(recordEquality(ne, typeOf, everyUser)).toBeNull();
  });
});

describe("toRecordFilter", () => {
  it("compiles and/or of equalities", () => {
    const e: Expression = {
      kind: "or",
      args: [
        eq(v("record.pinned"), lit(true)),
        {
          kind: "and",
          args: [eq(v("record.ownerId"), v("user.id")), eq(v("record.rank"), lit(1))],
        },
      ],
    };
    expect(toRecordFilter(e, typeOf, everyUser)).toEqual({
      kind: "or",
      args: [
        { kind: "eq", variable: "record.pinned", value: { kind: "literal", value: true } },
        {
          kind: "and",
          args: [
            {
              kind: "eq",
              variable: "record.ownerId",
              value: { kind: "user", variable: "user.id" },
            },
            { kind: "eq", variable: "record.rank", value: { kind: "literal", value: 1 } },
          ],
        },
      ],
    });
  });
  // A part that reads only the caller is the same for every row: a target decides it per request
  // with Ring 1 itself, before the query, and filters by the rest.
  it("keeps a part that reads no record variable as a caller test, decided before the query", () => {
    const role: Expression = { kind: "eq", left: v("user.role"), right: lit("editor") };
    expect(toRecordFilter(role, typeOf, everyUser)).toEqual({ kind: "caller", expression: role });
    const mixed: Expression = { kind: "and", args: [eq(v("record.ownerId"), v("user.id")), role] };
    expect(toRecordFilter(mixed, typeOf, everyUser)).toEqual({
      kind: "and",
      args: [
        { kind: "eq", variable: "record.ownerId", value: { kind: "user", variable: "user.id" } },
        { kind: "caller", expression: role },
      ],
    });
    const notRole: Expression = { kind: "not", arg: role };
    expect(toRecordFilter(notRole, typeOf, everyUser)).toEqual({
      kind: "caller",
      expression: notRole,
    });
  });
  it("keeps no caller test for a user variable the target cannot bind", () => {
    const role: Expression = { kind: "eq", left: v("user.role"), right: lit("editor") };
    expect(toRecordFilter(role, typeOf, ["user.id"])).toBeNull();
  });
  it("is null when any part is outside the subset", () => {
    const e: Expression = {
      kind: "and",
      args: [eq(v("record.pinned"), lit(true)), { kind: "not", arg: v("record.pinned") }],
    };
    expect(toRecordFilter(e, typeOf, everyUser)).toBeNull();
  });
  // A relation path is unbound where the relation holds no entry, and Ring 1 answers an `or` whose
  // part errors before a true one with the error, which denies; SQL reads that part as false and
  // goes on. Only the last part of an `or` may read one, where both deny alike.
  describe("a relation path", () => {
    const pathTypeOf = (name: string): FieldType | undefined =>
      name === "record.profile.ownerId" ? "integer" : typeOf(name);
    const path = eq(v("record.profile.ownerId"), v("user.id"));
    const pinned = eq(v("record.pinned"), lit(true));
    it("compiles as an equality like any record variable", () => {
      expect(toRecordFilter(path, pathTypeOf, everyUser)).toEqual({
        kind: "eq",
        variable: "record.profile.ownerId",
        value: { kind: "user", variable: "user.id" },
      });
      expect(
        toRecordFilter({ kind: "and", args: [path, pinned] }, pathTypeOf, everyUser),
      ).not.toBeNull();
    });
    it("compiles as the last part of an or, where SQL and Ring 1 deny alike", () => {
      expect(
        toRecordFilter({ kind: "or", args: [pinned, path] }, pathTypeOf, everyUser),
      ).not.toBeNull();
    });
    it("is null before another part of an or, where Ring 1 denies what SQL would let through", () => {
      expect(
        toRecordFilter({ kind: "or", args: [path, pinned] }, pathTypeOf, everyUser),
      ).toBeNull();
      const nested: Expression = { kind: "and", args: [pinned, path] };
      expect(
        toRecordFilter({ kind: "or", args: [nested, pinned] }, pathTypeOf, everyUser),
      ).toBeNull();
    });
  });
});
