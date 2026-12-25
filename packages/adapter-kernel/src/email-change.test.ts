import { parseDocument, type IrDocument } from "@camis/ir-schema";
import { validateBundle, type IrBundle, type Role } from "@camis/permissions";
import { describe, expect, it } from "vitest";
import {
  emailChangeGap,
  emailChangeSettings,
  emailChangeWithoutRolesGap,
  withEmailChange,
} from "./email-change";
import { EMAIL_CHANGE_VECTORS } from "./email-change-vectors";

const document = (accounts: IrDocument["accounts"] | null = { emailChange: {} }): IrDocument => ({
  version: 1,
  contentTypes: [
    { name: "Member", kind: "collection", builtin: "user", fields: [] },
    { name: "Note", kind: "collection", fields: [{ type: "string", name: "title" }] },
  ],
  components: [],
  ...(accounts === null ? {} : { accounts }),
});
const users = (...actions: ("read" | "update" | "delete")[]) => ({
  contentType: "Member",
  actions,
});
const roles: Role[] = [
  { name: "public", grants: [] },
  { name: "member", grants: [], endpoints: [] },
  { name: "support", admin: true, grants: [users("read")] },
  { name: "owner", admin: true, grants: [users("read", "update", "delete")] },
  { name: "writer", admin: true, grants: [] },
];
const bundle = (over: Partial<IrBundle> = {}): IrBundle => ({
  document: document(),
  roles,
  defaultRole: "member",
  ...over,
});
const own = {
  contentType: "EmailChange",
  actions: ["read", "delete"],
  condition: {
    kind: "eq",
    left: { kind: "var", name: "record.ownerId" },
    right: { kind: "var", name: "user.id" },
  },
  assign: { owner: "user.id" },
};

describe("withEmailChange", () => {
  const expanded = withEmailChange(bundle());
  const type = expanded.document.contentTypes.find((ct) => ct.name === "EmailChange")!;

  it("leaves a bundle that does not ask for it as it is", () => {
    for (const accounts of [null, {}]) {
      const plain = bundle({ document: document(accounts) });
      expect(withEmailChange(plain)).toBe(plain);
    }
  });

  it("adds IR that is valid as written by hand", () => {
    expect(parseDocument(expanded.document).ok).toBe(true);
    expect(validateBundle(expanded).ok).toBe(true);
    expect(expanded.document).not.toHaveProperty("accounts");
    expect(expanded.defaultRole).toBe("member");
  });

  it("adds the type last, so a table of the project's keeps its place", () => {
    expect(expanded.document.contentTypes.map((ct) => ct.name)).toEqual([
      "Member",
      "Note",
      "EmailChange",
    ]);
    expect(type.names).toEqual({
      display: "Email change",
      plural: "EmailChanges",
      collection: "email_changes",
    });
    expect(type.options).toMatchObject({ apiActions: ["list", "read", "delete"] });
  });

  it("belongs to the built-in user, by whatever name", () => {
    expect(type.fields.find((f) => f.name === "owner")).toMatchObject({ target: "Member" });
  });

  it("hides the code's hash, and lets no client write", () => {
    const fields = new Map(type.fields.map((f) => [f.name, f]));
    expect([...fields.keys()]).toEqual(["owner", "newEmail", "tokenHash", "expiresAt"]);
    expect(fields.get("tokenHash")).toMatchObject({ private: true, unique: true, maxLength: 64 });
    for (const name of ["newEmail", "tokenHash", "expiresAt"])
      expect(fields.get(name)).toMatchObject({ writable: false, required: true });
  });

  it("has a private stamp of the credentials, for a target that keeps one", () => {
    const stamped = withEmailChange(bundle(), { stamp: true });
    expect(
      stamped.document.contentTypes.at(-1)!.fields.find((f) => f.name === "accountStamp"),
    ).toMatchObject({ private: true, writable: false, required: true });
  });

  it("adds the endpoints after the project's", () => {
    const mine = {
      name: "Mine",
      contentType: "Note",
      method: "GET" as const,
      path: "/mine",
    };
    const { endpoints } = withEmailChange(
      bundle({ document: { ...document(), endpoints: [mine] } }),
    ).document;
    expect(endpoints!.map((e) => e.name)).toEqual([
      "Mine",
      "RequestEmailChange",
      "ResendEmailChange",
      "ConfirmEmailChange",
    ]);
  });

  it("gives every role but public its own change, and the calls that ask for one", () => {
    const [guest, member] = expanded.roles;
    expect(guest).toEqual(roles[0]);
    expect(member).toEqual({
      name: "member",
      grants: [own],
      endpoints: ["RequestEmailChange", "ResendEmailChange"],
    });
  });

  it("gives an admin role what it may do to every user", () => {
    const grants = Object.fromEntries(expanded.roles.map((r) => [r.name, r.grants]));
    expect(grants.support!.slice(1)).toEqual([
      { contentType: "EmailChange", actions: ["read"] },
      { ...own, actions: ["delete"] },
    ]);
    expect(grants.owner!.slice(1)).toEqual([
      { contentType: "EmailChange", actions: ["read", "delete"] },
    ]);
    expect(grants.writer).toEqual([own]);
  });

  it("counts no conditional grant as every user", () => {
    const [role] = withEmailChange(
      bundle({
        roles: [
          {
            name: "lead",
            admin: true,
            grants: [
              {
                ...users("read"),
                condition: { kind: "lit", value: true },
              },
            ],
          },
        ],
      }),
    ).roles;
    expect(role!.grants.slice(1)).toEqual([own]);
  });

  it("adds nothing without a role to grant it to", () => {
    const open = bundle({ roles: [] });
    const { document: left } = withEmailChange(open);
    expect(left.contentTypes).toEqual(open.document.contentTypes);
    expect(left).not.toHaveProperty("endpoints");
    expect(emailChangeWithoutRolesGap(open)).toMatchObject([{ feature: "emailChange" }]);
    expect(emailChangeWithoutRolesGap(bundle())).toEqual([]);
  });
});

describe("emailChangeSettings", () => {
  it("fills in what the project leaves out", () => {
    const settings = emailChangeSettings(
      bundle({
        document: document({ emailChange: { mails: { taken: { subject: "S", text: "T" } } } }),
      }),
    )!;
    expect(settings.minutes).toBe(30);
    expect(settings.mails.taken).toEqual({ subject: "S", text: "T" });
    expect(settings.mails.link.text).toContain("{{url}}");
  });

  it("is absent where nothing asks for it, or no role can have it", () => {
    expect(emailChangeSettings(bundle({ document: document({}) }))).toBeUndefined();
    expect(emailChangeSettings(bundle({ roles: [] }))).toBeUndefined();
  });
});

describe("emailChangeGap", () => {
  it("names the target that serves no such flow", () => {
    expect(emailChangeGap(document(), "the Express target has no accounts")).toEqual([
      {
        feature: "emailChange",
        location: {},
        severity: "downgrade",
        message: "accounts.emailChange is not generated: the Express target has no accounts",
      },
    ]);
    expect(emailChangeGap(document({}), "x")).toEqual([]);
  });
});

describe("EMAIL_CHANGE_VECTORS", () => {
  it("names each scenario once, and each value only once it has been kept", () => {
    const names = EMAIL_CHANGE_VECTORS.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    for (const { name, steps } of EMAIL_CHANGE_VECTORS) {
      const kept = new Set<string>();
      for (const step of steps) {
        const used = [...JSON.stringify([step.path, step.body]).matchAll(/\{\{(\w+)\}\}/g)];
        for (const [, value] of used) expect(kept, `${name}: ${step.path}`).toContain(value);
        for (const value of [step.keepCode, step.keepId]) if (value !== undefined) kept.add(value);
      }
    }
  });
});
