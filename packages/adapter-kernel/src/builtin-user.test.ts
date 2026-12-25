import type { ContentType, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { builtinUserGaps, withKeptUserFields, type NativeUserFields } from "./builtin-user";

const NATIVE: NativeUserFields = {
  username: { types: ["string"], states: { required: true, unique: true, minLength: 3 } },
  email: { types: ["email", "string"], states: { required: true } },
  confirmed: { types: ["boolean"], states: { default: false } },
};

const withUser = (fields: ContentType["fields"], builtin = true): IrDocument => ({
  version: 1,
  contentTypes: [
    { name: "Member", kind: "collection", ...(builtin ? { builtin: "user" } : {}), fields },
    { name: "Team", kind: "collection", fields: [] },
  ],
  components: [],
});
const gapsOf = (fields: ContentType["fields"], builtin?: boolean) =>
  builtinUserGaps(withUser(fields, builtin), "a target", NATIVE);

// The target brings its own user model, so a field it does not hold has nowhere to go (#160).
describe("a field of the builtin user the target's users lack", () => {
  it("is a gap naming the type and the field", () => {
    expect(gapsOf([{ type: "string", name: "nickname" }])).toEqual([
      {
        feature: "builtinUserField",
        location: { contentType: "Member", field: "nickname" },
        severity: "downgrade",
        message:
          '"nickname" is dropped: a target brings its own users, which hold no such field (they hold username, email, confirmed); state it on a content type of the project with a relation to "Member"',
      },
    ]);
  });

  it("is a gap where the target holds the name as another type", () => {
    expect(gapsOf([{ type: "integer", name: "confirmed" }])).toMatchObject([
      {
        feature: "builtinUserField",
        severity: "downgrade",
        location: { contentType: "Member", field: "confirmed" },
        message: expect.stringContaining("hold it as boolean, not integer") as string,
      },
    ]);
  });

  it("is an error where the other type of a relation would read it", () => {
    const relation = { type: "relation", name: "team", relationKind: "manyToOne", target: "Team" };
    expect(gapsOf([relation as never])).toMatchObject([{ severity: "downgrade" }]);
    expect(gapsOf([{ ...relation, inverse: "members" } as never])).toMatchObject([
      {
        severity: "error",
        location: { contentType: "Member", field: "team" },
        message: expect.stringContaining('"members" of "Team"') as string,
      },
    ]);
  });

  it("is no gap for a field they hold, or on a type of the project's own", () => {
    expect(
      gapsOf([
        { type: "string", name: "username", required: true, unique: true, minLength: 3 },
        { type: "email", name: "email", required: true },
        { type: "boolean", name: "confirmed", default: false },
      ]),
    ).toEqual([]);
    expect(gapsOf([{ type: "string", name: "nickname" }], false)).toEqual([]);
  });
});

describe("a rule on a field the target's users hold", () => {
  it("is a gap naming each rule they do not apply", () => {
    expect(
      gapsOf([
        { type: "string", name: "username", minLength: 5, maxLength: 20, pattern: "^[a-z]+$" },
        { type: "boolean", name: "confirmed", default: true, required: true },
      ]),
    ).toEqual([
      {
        feature: "builtinUserRule",
        location: { contentType: "Member", field: "username" },
        severity: "downgrade",
        message:
          '"username" is a field of the users a target brings, which do not apply its minLength, maxLength and pattern',
      },
      {
        feature: "builtinUserRule",
        location: { contentType: "Member", field: "confirmed" },
        severity: "downgrade",
        message:
          '"confirmed" is a field of the users a target brings, which do not apply its required and default',
      },
    ]);
  });
});

describe("a rule of the builtin user's field", () => {
  const ruleOf = (field: ContentType["fields"][number]) =>
    gapsOf([field]).map((gap) => [gap.feature, gap.message.replace(/^.*do not apply its /, "")]);

  it("names a stated writable, which registration and the account's own forms write", () => {
    for (const writable of [false, "create"] as const)
      expect(ruleOf({ type: "email", name: "email", writable })).toEqual([
        ["builtinUserRule", "writable"],
      ]);
    expect(ruleOf({ type: "email", name: "email", writable: true })).toEqual([]);
  });

  it("names a default other than the one they apply, a false one too", () => {
    const native: NativeUserFields = {
      confirmed: { types: ["boolean"], states: { default: true } },
      blocked: { types: ["boolean"] },
    };
    const names = (field: ContentType["fields"][number]) =>
      builtinUserGaps(withUser([field]), "a target", native).map((gap) => gap.location.field);
    expect(names({ type: "boolean", name: "confirmed", default: false })).toEqual(["confirmed"]);
    expect(names({ type: "boolean", name: "blocked", default: false })).toEqual(["blocked"]);
    expect(names({ type: "boolean", name: "confirmed", default: true })).toEqual([]);
  });
});

describe("a hook on the builtin user", () => {
  const native: NativeUserFields = {
    username: { types: ["string"] },
    recoveryCode: { types: ["string"], states: { private: true } },
  };
  const fields: ContentType["fields"] = [
    { type: "string", name: "username" },
    { type: "string", name: "recoveryCode", private: true },
  ];
  const hooked = (names: string[], contentType = "Member") =>
    builtinUserGaps(
      {
        ...withUser(fields),
        hooks: [
          {
            name: "TellOwner",
            trigger: "afterUpdate",
            contentType,
            input: names.map((name) => ({ name, type: "string" })),
            output: [],
          },
        ],
      },
      "a target",
      native,
    );

  it("is refused a field the target keeps private, which proves the account", () => {
    expect(hooked(["username", "recoveryCode"])).toEqual([
      {
        feature: "accountHookSecret",
        location: { contentType: "Member", field: "recoveryCode" },
        severity: "error",
        message:
          'hook "TellOwner" names "recoveryCode", which a target keeps private: what proves an account is handed to no hook',
      },
    ]);
  });

  it("is given the others, and one of another type its own fields", () => {
    expect(hooked(["username"])).toEqual([]);
    expect(hooked(["recoveryCode"], "Team")).toEqual([]);
  });
});

describe("withKeptUserFields", () => {
  it("leaves out of the builtin user what the target drops, and nothing else", () => {
    const doc = withUser([
      { type: "string", name: "username" },
      { type: "string", name: "nickname" },
      { type: "integer", name: "confirmed" },
    ]);
    const kept = withKeptUserFields(doc, NATIVE);
    expect(kept.contentTypes[0]!.fields).toEqual([{ type: "string", name: "username" }]);
    expect(kept.contentTypes[1]).toEqual(doc.contentTypes[1]);
    const whole = withUser([{ type: "string", name: "username" }]);
    expect(withKeptUserFields(whole, NATIVE)).toEqual(whole);
  });
});
