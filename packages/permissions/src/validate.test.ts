import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import { validateBundle } from "./validate";

const doc: IrDocument = {
  version: 1,
  contentTypes: [
    { name: "Article", kind: "collection", fields: [{ type: "string", name: "title" }] },
  ],
  components: [],
};

describe("validateBundle", () => {
  it("accepts grants and field rules that reference existing targets", () => {
    const r = validateBundle({
      document: doc,
      roles: [
        {
          name: "Ed",
          grants: [
            {
              contentType: "Article",
              actions: ["read"],
              fieldRules: [{ field: "title", access: "read" }],
            },
          ],
        },
      ],
    });
    expect(r.ok).toBe(true);
  });
  it("rejects a grant on an unknown content type", () => {
    const r = validateBundle({
      document: doc,
      roles: [{ name: "Ed", grants: [{ contentType: "Ghost", actions: ["read"] }] }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("unknown_grant_content_type");
  });
  it("rejects a field rule on an unknown field", () => {
    const r = validateBundle({
      document: doc,
      roles: [
        {
          name: "Ed",
          grants: [
            {
              contentType: "Article",
              actions: ["read"],
              fieldRules: [{ field: "ghost", access: "read" }],
            },
          ],
        },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("unknown_field_rule_field");
  });
});

const ownedDoc: IrDocument = {
  version: 1,
  contentTypes: [
    {
      name: "User",
      kind: "collection",
      builtin: "user",
      fields: [{ type: "string", name: "username" }],
    },
    {
      name: "Note",
      kind: "collection",
      fields: [
        { type: "string", name: "text" },
        { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
        { type: "relation", name: "tags", relationKind: "manyToMany", target: "Note" },
      ],
    },
  ],
  components: [],
};

describe("validateBundle assign", () => {
  it("accepts assign on an owning relation to the builtin user", () => {
    const r = validateBundle({
      document: ownedDoc,
      roles: [
        {
          name: "a",
          grants: [{ contentType: "Note", actions: ["create"], assign: { owner: "user.id" } }],
        },
      ],
    });
    expect(r.ok).toBe(true);
  });
  it("rejects assign on an unknown field", () => {
    const r = validateBundle({
      document: ownedDoc,
      roles: [
        {
          name: "a",
          grants: [{ contentType: "Note", actions: ["create"], assign: { nope: "user.id" } }],
        },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]?.code).toBe("unknown_assign_field");
  });
  it("rejects assign on a field that is not an owning relation to the builtin user", () => {
    const r = validateBundle({
      document: ownedDoc,
      roles: [
        {
          name: "a",
          grants: [{ contentType: "Note", actions: ["create"], assign: { tags: "user.id" } }],
        },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]?.code).toBe("assign_not_user_relation");
  });
  it("carries defaultRole through", () => {
    const r = validateBundle({
      document: ownedDoc,
      roles: [{ name: "a", grants: [] }],
      defaultRole: "a",
    });
    expect(r.ok && r.value.defaultRole).toBe("a");
  });
  // defaultRole is assigned verbatim on /auth/local/register; a typo there produces an app that
  // silently registers users with no role at all, which only shows up as a 403 much later.
  it("rejects a defaultRole that does not name a declared role", () => {
    const r = validateBundle({
      document: ownedDoc,
      roles: [{ name: "authenticated", grants: [] }],
      defaultRole: "authenticatd",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors[0]?.code).toBe("unknown_default_role");
      expect(r.errors[0]?.path).toEqual(["defaultRole"]);
      expect(r.errors[0]?.location.rule).toBe("authenticatd");
    }
  });
});

describe("validateBundle — admin roles", () => {
  it("refuses the public role as an admin role: a guest has no account to sign in with", () => {
    const r = validateBundle({
      document: doc,
      roles: [{ name: "public", admin: true, grants: [] }],
    });
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.errors.map((e) => [e.code, e.location])).toEqual([
      ["public_admin_role", { rule: "public" }],
    ]);
  });
});

describe("validateBundle endpoints", () => {
  const withEndpoint: IrDocument = {
    ...doc,
    endpoints: [
      { name: "ArticleLike", contentType: "Article", method: "POST", path: "/articles/:id/like" },
    ],
  };

  it("lets a role list the endpoints its users may call", () => {
    const r = validateBundle({
      document: withEndpoint,
      roles: [{ name: "Ed", grants: [], endpoints: ["ArticleLike"] }],
    });
    expect(r.ok).toBe(true);
  });

  it("rejects an endpoint the document does not declare", () => {
    const r = validateBundle({
      document: withEndpoint,
      roles: [{ name: "Ed", grants: [], endpoints: ["ArticleShare"] }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.errors.map((e) => [e.code, e.path])).toEqual([
        ["unknown_role_endpoint", ["roles", 0, "endpoints", 0]],
      ]);
  });
});

describe("validateBundle relation paths", () => {
  const owned: IrDocument = {
    version: 1,
    contentTypes: [
      { name: "User", kind: "collection", builtin: "user", fields: [] },
      {
        name: "Property",
        kind: "collection",
        fields: [
          { type: "string", name: "name" },
          { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
        ],
      },
      {
        name: "Event",
        kind: "collection",
        fields: [
          { type: "relation", name: "property", relationKind: "manyToOne", target: "Property" },
          { type: "relation", name: "photos", relationKind: "oneToMany", target: "Property" },
        ],
      },
    ],
    components: [],
  } as IrDocument;
  const reading = (name: string, where: "condition" | "when" = "condition") => {
    const condition = {
      kind: "eq" as const,
      left: { kind: "var" as const, name },
      right: { kind: "var" as const, name: "user.id" },
    };
    return validateBundle({
      document: owned,
      roles: [
        {
          name: "member",
          grants: [
            where === "condition"
              ? { contentType: "Event", actions: ["read"], condition }
              : {
                  contentType: "Event",
                  actions: ["read"],
                  fieldRules: [{ field: "property", access: "read", when: condition }],
                },
          ],
        },
      ],
    });
  };

  it("accepts a condition one owning relation deep", () => {
    expect(reading("record.property.ownerId").ok).toBe(true);
    expect(reading("record.property.name").ok).toBe(true);
  });
  it("refuses a condition two relations deep, naming the limit", () => {
    const r = reading("record.property.owner.id");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => [e.code, e.path])).toEqual([
        ["relation_path_too_deep", ["roles", 0, "grants", 0, "condition"]],
      ]);
      expect(r.errors[0]!.message).toContain("record.property.owner.id");
      expect(r.errors[0]!.message).toContain("one owning relation");
    }
  });
  it("refuses a path through a field that is not an owning relation, or to no field", () => {
    for (const name of ["record.photos.name", "record.title.name", "record.property.colour"]) {
      const r = reading(name);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.map((e) => e.code)).toEqual(["unknown_relation_path"]);
    }
  });
  it("holds a field rule's condition to the same limit", () => {
    const r = reading("record.property.owner.id", "when");
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.errors.map((e) => [e.code, e.path])).toEqual([
        ["relation_path_too_deep", ["roles", 0, "grants", 0, "fieldRules", 0, "when"]],
      ]);
  });
});

describe("validateBundle sign-up roles", () => {
  const screened = (roles: string[]): IrDocument => ({
    ...doc,
    contentTypes: [
      ...doc.contentTypes.filter((ct) => ct.builtin !== "user"),
      { name: "User", kind: "collection", builtin: "user", fields: [] },
    ],
    accounts: { signUp: { hook: "ScreenSignUp", roles } },
  });

  it("lets the screen give a declared role that is neither public nor an admin's", () => {
    const r = validateBundle({
      document: screened(["teacher"]),
      roles: [{ name: "teacher", grants: [] }],
      defaultRole: "teacher",
    });
    expect(r.ok).toBe(true);
  });

  it("needs a default role for the sign-ups it gives none", () => {
    const r = validateBundle({
      document: screened(["teacher"]),
      roles: [{ name: "teacher", grants: [] }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.code)).toEqual(["sign_up_roles_without_default_role"]);
  });

  it("rejects a role that is undeclared, public or an admin's", () => {
    const r = validateBundle({
      document: screened(["ghost", "public", "boss"]),
      roles: [
        { name: "public", grants: [] },
        { name: "boss", admin: true, grants: [] },
      ],
      defaultRole: "public",
    });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.errors.map((e) => [e.code, e.path])).toEqual([
        ["unknown_sign_up_role", ["document", "accounts", "signUp", "roles", 0]],
        ["sign_up_role_not_given", ["document", "accounts", "signUp", "roles", 1]],
        ["sign_up_role_not_given", ["document", "accounts", "signUp", "roles", 2]],
      ]);
  });
});
