import { describe, expect, it } from "vitest";
import type { IrDocument } from "@camis/ir-schema";
import type { Role } from "./model";
import { ownedRelations } from "./owned-relations";

const userRelation = (name: string) =>
  ({ type: "relation", name, relationKind: "manyToOne", target: "User" }) as const;

const doc = {
  version: 1,
  contentTypes: [
    { name: "User", kind: "collection", builtin: "user", fields: [] },
    { name: "Profile", kind: "collection", fields: [userRelation("owner")] },
    { name: "Note", kind: "collection", fields: [userRelation("owner"), userRelation("editor")] },
    { name: "Review", kind: "collection", fields: [userRelation("reviewer")] },
    { name: "Post", kind: "collection", fields: [userRelation("author")] },
  ],
  components: [],
} as unknown as IrDocument;

const roles: Role[] = [
  {
    name: "authenticated",
    grants: [
      { contentType: "Note", actions: ["create"], assign: { owner: "user.id" } },
      { contentType: "Profile", actions: ["create", "read"], assign: { owner: "user.id" } },
      // Read only: no grant assigns its reviewer, so a review is not its reviewer's.
      { contentType: "Review", actions: ["read"] },
    ],
  },
  {
    name: "editor",
    grants: [
      { contentType: "Note", actions: ["update"], assign: { editor: "user.id" } },
      { contentType: "Post", actions: ["create"], assign: { author: "user.id" } },
    ],
  },
];

describe("ownedRelations", () => {
  it("gives each type whose grants assign a relation from user.id its assigned fields, in IR order", () => {
    expect([...ownedRelations(doc, roles)]).toEqual([
      ["Profile", ["owner"]],
      ["Note", ["editor", "owner"]],
      ["Post", ["author"]],
    ]);
  });
  it("leaves out a relation to the user that no grant assigns", () => {
    expect(ownedRelations(doc, roles).has("Review")).toBe(false);
  });
  it("is empty without roles", () => {
    expect(ownedRelations(doc, []).size).toBe(0);
  });
});
