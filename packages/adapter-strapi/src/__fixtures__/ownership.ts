import type { Expression } from "@camis/expr";
import type { IrBundle } from "@camis/permissions";

const owned: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
};
const shared: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.shared" },
  right: { kind: "lit", value: true },
};

/** A category no one has locked. */
const unlocked: Expression = {
  kind: "ne",
  left: { kind: "var", name: "record.label" },
  right: { kind: "lit", value: "locked" },
};

/** A null literal: the note has no owner. */
const unowned: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "lit", value: null },
};

const unshared: Expression = {
  kind: "ne",
  left: { kind: "var", name: "record.shared" },
  right: { kind: "lit", value: true },
};

/**
 * Notes owned by the account that made them: members manage their own, guests read the shared
 * ones, reviewers read every note but edit only their own, contributors may only add private
 * notes (a note is shared unless it says otherwise) and read tags, drafters read the notes no one
 * owns, and the admin role does anything. Tags reach
 * notes directly, through a parent tag, and through a repeatable reference component. A note
 * belongs to a category (whose `notes` inverse a reviewer may write, on a category no one has
 * locked: a condition, so the reviewer's admin-panel copy, which cannot read `record.*`, writes no
 * category and so links no note from it unchecked), pins tags (each tag pinned on one note at
 * most: `Tag.pinnedOn`, whose inverse is `Note.pinned`, which the admin role may write as it
 * updates tags outright), and has an attachment; a
 * reference has an image. Members upload files and delete them, which the upload API allows only
 * on entries they may update or files they uploaded. A single type, the home page, features a
 * category; reviewers update it through Strapi's own single type controller.
 */
export const ownershipBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "User",
        kind: "collection",
        builtin: "user",
        fields: [
          { type: "string", name: "username" },
          { type: "email", name: "email" },
        ],
      },
      { name: "File", kind: "collection", builtin: "file", fields: [] },
      {
        name: "Note",
        kind: "collection",
        fields: [
          { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
          { type: "string", name: "title" },
          { type: "boolean", name: "shared", default: true },
          { type: "media", name: "attachment" },
          {
            type: "relation",
            name: "category",
            relationKind: "manyToOne",
            target: "Category",
            inverse: "notes",
          },
        ],
      },
      { name: "Category", kind: "collection", fields: [{ type: "string", name: "label" }] },
      {
        name: "Front",
        kind: "single",
        fields: [
          { type: "string", name: "headline" },
          { type: "relation", name: "featured", relationKind: "manyToOne", target: "Category" },
        ],
      },
      {
        name: "Tag",
        kind: "collection",
        fields: [
          { type: "string", name: "label" },
          { type: "relation", name: "note", relationKind: "manyToOne", target: "Note" },
          { type: "relation", name: "parent", relationKind: "manyToOne", target: "Tag" },
          { type: "component", name: "refs", component: "Reference", repeatable: true },
          // Owned here: Strapi refuses a bidirectional oneToMany as the owning side.
          {
            type: "relation",
            name: "pinnedOn",
            relationKind: "manyToOne",
            target: "Note",
            inverse: "pinned",
          },
        ],
      },
    ],
    components: [
      {
        name: "Reference",
        fields: [
          { type: "relation", name: "note", relationKind: "manyToOne", target: "Note" },
          { type: "media", name: "image" },
        ],
      },
    ],
  },
  roles: [
    {
      name: "public",
      grants: [
        { contentType: "Note", actions: ["read"], condition: shared },
        { contentType: "Tag", actions: ["read"] },
      ],
    },
    {
      name: "member",
      grants: [
        {
          contentType: "Note",
          actions: ["create", "read", "update", "delete"],
          condition: owned,
          assign: { owner: "user.id" },
        },
        { contentType: "Tag", actions: ["create", "read"] },
        { contentType: "File", actions: ["create", "delete"] },
      ],
    },
    {
      name: "contributor",
      grants: [
        {
          contentType: "Note",
          actions: ["create"],
          condition: unshared,
          assign: { owner: "user.id" },
        },
        { contentType: "Tag", actions: ["read"] },
      ],
    },
    {
      name: "drafter",
      grants: [
        { contentType: "Note", actions: ["read"], condition: unowned },
        { contentType: "Tag", actions: ["read"] },
      ],
    },
    {
      name: "reviewer",
      grants: [
        { contentType: "Note", actions: ["read"] },
        { contentType: "Note", actions: ["update", "delete"], condition: owned },
        { contentType: "Category", actions: ["read"] },
        { contentType: "Category", actions: ["update"], condition: unlocked },
        { contentType: "Front", actions: ["update"] },
        { contentType: "File", actions: ["read"] },
      ],
    },
    {
      name: "manager",
      admin: true,
      grants: [
        { contentType: "Note", actions: ["create", "read", "update", "delete"] },
        { contentType: "Tag", actions: ["read", "update"] },
      ],
    },
  ],
};
