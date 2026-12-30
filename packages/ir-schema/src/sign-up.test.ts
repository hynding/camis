import { describe, expect, it } from "vitest";
import { irDocument } from "./document";

const user = { name: "User", kind: "collection", builtin: "user", fields: [] };
const note = { name: "Note", kind: "collection", fields: [{ type: "string", name: "title" }] };

const document = (signUp: unknown, rest: Record<string, unknown> = {}) =>
  irDocument.safeParse({
    version: 1,
    contentTypes: [user, note],
    components: [],
    accounts: { signUp },
    ...rest,
  });
const codes = (result: ReturnType<typeof document>): unknown[] =>
  result.success
    ? []
    : result.error.issues.map((i) => ("params" in i ? i.params?.irCode : undefined) ?? i.code);

// A sign-up's screen: hand-written code that sees each sign-up (a password's or a provider's
// first) before any account is made, with fields the visitor sends that are never stored, and
// refuses it or chooses the new account's role.
describe("accounts.signUp", () => {
  it("names its hook, the fields it reads and the roles it may give", () => {
    const signUp = {
      hook: "ScreenSignUp",
      fields: [
        { name: "role", type: "string" },
        { name: "birthMonth", type: "integer" },
      ],
      roles: ["teacher", "student"],
    };
    const parsed = document(signUp);
    expect(parsed.success && parsed.data.accounts?.signUp).toEqual(signUp);
  });

  it("needs only its hook", () => {
    expect(document({ hook: "ScreenSignUp" }).success).toBe(true);
    expect(codes(document({}))).toContain("invalid_type");
    expect(codes(document({ hook: "screen" }))).not.toEqual([]);
  });

  it("needs the built-in user", () => {
    const parsed = irDocument.safeParse({
      version: 1,
      contentTypes: [note],
      components: [],
      accounts: { signUp: { hook: "ScreenSignUp" } },
    });
    expect(codes(parsed)).toContain("sign_up_without_user");
  });

  it("reads no field a sign-up already has, nor one twice", () => {
    for (const name of ["username", "email", "password"])
      expect(codes(document({ hook: "S", fields: [{ name, type: "string" }] }))).toContain(
        "sign_up_field_reserved",
      );
    const twice = document({
      hook: "S",
      fields: [
        { name: "role", type: "string" },
        { name: "role", type: "integer" },
      ],
    });
    expect(codes(twice)).toContain("duplicate_sign_up_field");
  });

  it("gives a hook's name to no other hand-written code", () => {
    const parsed = document(
      { hook: "Nightly" },
      { schedules: [{ name: "Nightly", cron: "0 3 * * *" }] },
    );
    expect(codes(parsed)).toContain("sign_up_hook_name_taken");
  });

  it("names each role it may give once", () => {
    expect(codes(document({ hook: "S", roles: ["teacher", "teacher"] }))).toContain(
      "duplicate_sign_up_role",
    );
    expect(codes(document({ hook: "S", roles: [] }))).not.toEqual([]);
  });
});
