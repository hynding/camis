import { describe, expect, it } from "vitest";
import type { GenerateOptions } from "@camis/adapter-kernel";
import type { ContentType, Field } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";
import { filamentAdapter } from "../generate";

// An API token stands for no role and no user, so no condition can be decided for it: the app
// serves it every row within its scopes, which the report says (issue #115).

const owner: Field = { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" };
const type = (name: string, ...fields: Field[]): ContentType => ({
  name,
  kind: "collection",
  fields: [{ type: "string", name: "title" }, ...fields],
});
const mine = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
} as const;
const bundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      { name: "User", kind: "collection", builtin: "user", fields: [] },
      type("Note", owner),
      type("Memo", owner),
      type("Topic"),
    ],
    components: [],
  },
  roles: [
    {
      name: "member",
      grants: [
        { contentType: "Note", actions: ["read", "update"], condition: mine },
        { contentType: "Memo", actions: ["create", "read"], assign: { owner: "user.id" } },
        { contentType: "Topic", actions: ["read"] },
      ],
    },
  ],
};
const tokenGaps = (options: Partial<GenerateOptions>, of: IrBundle = bundle) =>
  filamentAdapter
    .generate(of, { projectName: "p", ...options })
    .gaps.gaps.filter((g) => g.feature === "apiCustomToken");

describe("what an API token is held to on the Strapi API style", () => {
  it("is reported per type a role holds under a condition, or assigns a field of", () => {
    expect(tokenGaps({ apiStyle: "strapi" })).toEqual([
      {
        feature: "apiCustomToken",
        location: { contentType: "Note" },
        severity: "downgrade",
        message:
          'no API token is held to a condition on "Note": a custom one reads and writes every entry its scopes reach, as a read-only one reads them all and a full-access one writes them',
      },
      {
        feature: "apiCustomToken",
        location: { contentType: "Memo" },
        severity: "downgrade",
        message:
          '"owner" of "Memo" is assigned from the session user, and an API token has none: what a token sends there is ignored, and an entry it creates names no one',
      },
    ]);
  });
  it("is not where the app has no API tokens", () => {
    expect(tokenGaps({ apiStyle: "laravel" })).toEqual([]);
    expect(tokenGaps({ apiStyle: "strapi", storageLayout: "strapi" })).toEqual([]);
    expect(tokenGaps({ apiStyle: "strapi" }, { ...bundle, roles: [] })).toEqual([]);
  });
});
