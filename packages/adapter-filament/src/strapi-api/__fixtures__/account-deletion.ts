import type { Expression } from "@camis/expr";
import type { IrBundle } from "@camis/permissions";

/** A content API account's own entry: the entry's owner is the signed-in account. */
const isOwner: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
};

const owner = {
  type: "relation",
  name: "owner",
  relationKind: "manyToOne",
  target: "User",
  required: true,
} as const;

/**
 * A user deleting their own account (issue #135): the rows they own (a grant assigns their owner
 * from user.id) of a plain type (Note), a draft-and-publish one (Diary) and a localized one
 * (Recipe) go with it, while a Comment, which names a user no grant assigns, is nobody's. A
 * comment's link to a diary is set to null when the diary goes (a draft-and-publish target's key
 * removes); its link to a note refuses the note's delete (a plain target's key restricts). A
 * manager deletes any account. Hooks on the account hear of a new password and of its deletion
 * (issue #159, AccountHooksTest). CI's account-deletion job overlays it (scripts/overlay.ts --bundle
 * account-deletion) and runs AccountDeletionTest on SQLite, MySQL and PostgreSQL.
 */
export const accountDeletionBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "User",
        kind: "collection",
        builtin: "user",
        fields: [
          { type: "string", name: "username", required: true, unique: true },
          { type: "email", name: "email", required: true, unique: true },
        ],
      },
      {
        name: "Note",
        kind: "collection",
        names: { plural: "Notes" },
        fields: [{ type: "string", name: "title", required: true }, owner],
      },
      {
        name: "Diary",
        kind: "collection",
        names: { plural: "Diaries" },
        options: { draftPublish: true },
        fields: [{ type: "string", name: "title", required: true }, owner],
      },
      {
        name: "Recipe",
        kind: "collection",
        names: { plural: "Recipes" },
        options: { localized: true },
        fields: [{ type: "string", name: "title", required: true }, owner],
      },
      {
        name: "Comment",
        kind: "collection",
        names: { plural: "Comments" },
        fields: [
          { type: "string", name: "body", required: true },
          { type: "relation", name: "author", relationKind: "manyToOne", target: "User" },
          { type: "relation", name: "note", relationKind: "manyToOne", target: "Note" },
          { type: "relation", name: "diary", relationKind: "manyToOne", target: "Diary" },
        ],
      },
    ],
    components: [],
    hooks: [
      {
        name: "TellOwner",
        trigger: "afterPasswordChange",
        contentType: "User",
        input: [
          { name: "id", type: "integer" },
          { name: "email", type: "string" },
        ],
        output: [],
      },
      {
        name: "CloseAccount",
        trigger: "beforeDelete",
        contentType: "User",
        input: [
          { name: "id", type: "integer" },
          { name: "email", type: "string" },
        ],
        output: [],
      },
    ],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        {
          contentType: "Note",
          actions: ["create", "read", "update", "delete"],
          condition: isOwner,
          assign: { owner: "user.id" },
        },
        {
          contentType: "Diary",
          actions: ["create", "read", "update", "delete", "publish"],
          condition: isOwner,
          assign: { owner: "user.id" },
        },
        {
          contentType: "Recipe",
          actions: ["create", "read", "update", "delete"],
          condition: isOwner,
          assign: { owner: "user.id" },
        },
        { contentType: "Comment", actions: ["read"] },
      ],
    },
    {
      name: "manager",
      grants: [
        { contentType: "User", actions: ["read", "delete"] },
        { contentType: "Comment", actions: ["read"] },
      ],
    },
  ],
};
