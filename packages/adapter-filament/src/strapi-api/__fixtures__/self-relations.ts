import type { Expression } from "@camis/expr";
import type { Field } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";

const ownsMemo: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
};

const manyToMany = (
  name: string,
  target: string,
  inverse?: string,
): Extract<Field, { type: "relation" }> => ({
  type: "relation",
  name,
  relationKind: "manyToMany",
  target,
  ...(inverse === undefined ? {} : { inverse }),
});

/**
 * Many-to-many relations whose two sides, or whose tables, would share a name (issue #170). A
 * source is linked to its own type with an inverse (`kin`) and without one (`peers`), and through
 * components of its own; a story keeps versions and locales, so publishing one copies its links; a
 * memo is read and written by its owner alone, so a link to another's is hidden and refused. A post
 * has two relations to tags and a tag one to posts: three relations between the same two types,
 * each with links of its own. The first keeps the table a single one always had. CI's
 * self-relations job overlays it (scripts/overlay.ts --bundle self-relations) on both API styles
 * and runs SelfRelationsTest and SelfRelationsApiTest.
 */
export const selfRelationsBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "User",
        kind: "collection",
        builtin: "user",
        fields: [{ type: "email", name: "email", required: true }],
      },
      {
        name: "Source",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          manyToMany("kin", "Source", "kinOf"),
          manyToMany("peers", "Source"),
          { type: "component", name: "card", component: "Card", repeatable: false },
          { type: "component", name: "cards", component: "Card", repeatable: true },
        ],
      },
      {
        name: "Story",
        kind: "collection",
        names: { plural: "Stories" },
        options: { draftPublish: true, localized: true },
        fields: [
          { type: "string", name: "title", required: true },
          manyToMany("sequels", "Story", "prequels"),
        ],
      },
      {
        name: "Memo",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
          manyToMany("cites", "Memo", "citedBy"),
        ],
      },
      {
        name: "Post",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          manyToMany("tags", "Tag", "posts"),
          manyToMany("featured", "Tag", "featuredIn"),
        ],
      },
      {
        name: "Tag",
        kind: "collection",
        fields: [{ type: "string", name: "title", required: true }, manyToMany("pinned", "Post")],
      },
    ],
    components: [
      {
        name: "Card",
        fields: [{ type: "string", name: "label" }, manyToMany("related", "Source")],
      },
    ],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        ...["Source", "Story", "Post", "Tag"].map((contentType) => ({
          contentType,
          actions: ["create" as const, "read" as const, "update" as const, "delete" as const],
        })),
        { contentType: "Story", actions: ["publish"] },
        {
          contentType: "Memo",
          actions: ["create", "read", "update", "delete"],
          condition: ownsMemo,
          assign: { owner: "user.id" },
        },
      ],
    },
    {
      name: "Editor",
      admin: true,
      grants: ["Source", "Story", "Memo", "Post", "Tag"].map((contentType) => ({
        contentType,
        actions: ["create" as const, "read" as const, "update" as const, "delete" as const],
      })),
    },
  ],
};
