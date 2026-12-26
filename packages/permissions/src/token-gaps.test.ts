import { describe, expect, it } from "vitest";
import type { Role } from "./model";
import {
  assignedTokenGap,
  tokenGap,
  typesUnderCondition,
  unconditionedTokenGap,
} from "./token-gaps";

const mine = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
} as const;

describe("the gaps of an API token, which stands for no role and no user", () => {
  it("are downgrades of one feature, on a type or on the project", () => {
    expect(tokenGap("m", "Note")).toEqual({
      feature: "apiCustomToken",
      location: { contentType: "Note" },
      severity: "downgrade",
      message: "m",
    });
    expect(tokenGap("m").location).toEqual({});
  });
  it("say which tokens a condition does not hold", () => {
    expect(unconditionedTokenGap("Note", { custom: "refused" }).message).toBe(
      'a full-access or read-only API token is held to no condition on "Note": it reads every entry, and a full-access one writes them',
    );
    expect(unconditionedTokenGap("Note", { custom: "unheld" }).message).toBe(
      'no API token is held to a condition on "Note": a custom one reads and writes every entry its scopes reach, as a read-only one reads them all and a full-access one writes them',
    );
  });
  it("say what becomes of a field a grant assigns", () => {
    expect(assignedTokenGap("Note", ["owner"]).message).toBe(
      '"owner" of "Note" is assigned from the session user, and an API token has none: what a token sends there is ignored, and an entry it creates names no one',
    );
    expect(assignedTokenGap("Note", ["editor", "owner"]).message).toMatch(
      /^"editor", "owner" of "Note" are assigned/,
    );
  });
  it("concern the types a role of the API holds under a condition", () => {
    const roles: Role[] = [
      {
        name: "member",
        grants: [
          { contentType: "Tag", actions: ["read"] },
          { contentType: "Note", actions: ["update"], condition: mine },
        ],
      },
      {
        name: "boss",
        admin: true,
        grants: [{ contentType: "Memo", actions: ["read"], condition: mine }],
      },
    ];
    expect([...typesUnderCondition(roles)]).toEqual(["Note"]);
  });
});
