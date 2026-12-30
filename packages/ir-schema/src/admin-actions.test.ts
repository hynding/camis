import { describe, expect, it } from "vitest";
import { irDocument } from "./document";

const doc = (actions: unknown, fields: unknown[] = []) => ({
  version: 1,
  components: [],
  contentTypes: [
    {
      name: "User",
      kind: "collection",
      fields: [{ type: "email", name: "email" }, { type: "string", name: "role" }, ...fields],
      actions,
    },
  ],
});
const codes = (v: unknown): unknown[] => {
  const r = irDocument.safeParse(v);
  return r.success
    ? []
    : r.error.issues.map((i) => ("params" in i ? i.params?.irCode : undefined) ?? i.message);
};

const deactivate = {
  name: "deactivate",
  label: "Deactivate",
  confirm: "They can no longer sign in.",
  allowWhen: {
    kind: "and",
    args: [
      {
        kind: "ne",
        left: { kind: "var", name: "record.id" },
        right: { kind: "var", name: "user.id" },
      },
      {
        kind: "ne",
        left: { kind: "var", name: "record.role" },
        right: { kind: "lit", value: "admin" },
      },
    ],
  },
  handler: "DeactivateUser",
};

describe("a content type's admin actions", () => {
  it("takes a row action with a confirmation, a condition and a hand-written handler", () => {
    expect(codes(doc([deactivate]))).toEqual([]);
  });

  it("takes a typed confirmation, inputs, the grant it needs, bulk use and a color", () => {
    expect(
      codes(
        doc([
          {
            name: "deleteAccount",
            handler: "DeleteAccount",
            requires: "delete",
            confirmWith: "email",
            color: "danger",
          },
          {
            name: "changeRole",
            handler: "ChangeRole",
            bulk: true,
            input: [
              { type: "enumeration", name: "role", values: ["teacher", "student"], required: true },
            ],
          },
        ]),
      ),
    ).toEqual([]);
  });

  it("refuses two actions of one name, and two actions sharing a handler", () => {
    expect(codes(doc([deactivate, deactivate]))).toContain("duplicate_action");
    expect(codes(doc([deactivate, { ...deactivate, name: "suspend" }]))).toContain(
      "duplicate_action_handler",
    );
  });

  it("refuses a typed confirmation of a field the type does not have", () => {
    expect(codes(doc([{ ...deactivate, confirmWith: "phone" }]))).toContain(
      "unknown_action_confirm_field",
    );
  });

  it("refuses a condition reading anything but the record and the user", () => {
    const allowWhen = {
      kind: "eq",
      left: { kind: "var", name: "env.debug" },
      right: { kind: "lit", value: true },
    };
    expect(codes(doc([{ ...deactivate, allowWhen }]))).toContain("action_condition_variable");
  });

  it("refuses an input that is not a plain value", () => {
    const input = [{ type: "relation", name: "owner", relationKind: "manyToOne", target: "User" }];
    expect(codes(doc([{ ...deactivate, input }]))).toContain("action_input_type");
  });

  it("takes inputs picked from a hook's choices and a rate limit", () => {
    const resend = {
      name: "resend",
      handler: "ResendVerification",
      input: [{ type: "string", name: "reason" }],
      choices: { reason: "ResendReasons" },
      limit: { max: 6, perMinutes: 1 },
    };
    expect(codes(doc([resend]))).toEqual([]);
  });

  it("refuses choices for no input or for an input that is not text or a whole number, and a limit of none", () => {
    const resend = {
      name: "resend",
      handler: "ResendVerification",
      input: [{ type: "boolean", name: "again" }],
      choices: { again: "Agains", nope: "Nopes" },
      limit: { max: 0, perMinutes: 1 },
    };
    const found = codes(doc([resend]));
    expect(found).toContain("unknown_choice_input");
    expect(found).toContain("choice_input_type");
    expect(found.length).toBeGreaterThanOrEqual(3);
  });
});
