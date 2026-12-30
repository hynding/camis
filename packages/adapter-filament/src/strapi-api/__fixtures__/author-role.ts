import type { Expression } from "@camis/expr";
import { CREATED_BY, CREATOR_SHARES_ROLE, type IrBundle } from "@camis/permissions";

/** Strapi's admin::is-creator: the entry was created by the signed-in admin account. */
const isCreator: Expression = {
  kind: "eq",
  left: { kind: "var", name: CREATED_BY },
  right: { kind: "var", name: "user.id" },
};

/** A content API account's own entry: the entry's owner is the signed-in account. */
const isOwner: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: { kind: "var", name: "user.id" },
};

/** Strapi's admin::has-same-role-as-creator: the entry's creator holds one of the account's roles. */
const sharesRole: Expression = {
  kind: "eq",
  left: { kind: "var", name: CREATOR_SHARES_ROLE },
  right: { kind: "lit", value: true },
};

/**
 * Strapi's default Editor and Author admin roles over a draft-and-publish type (Story) and a plain
 * one (Memo): the Editor may do everything, the Author only to entries it created, a Reviewer reads
 * and changes the memos an account of its role created. Memo's list and read are open to anyone,
 * as Strapi's route auth: false opens them. CI's author-role job overlays it (scripts/overlay.ts
 * --bundle author-role) and runs AuthorRoleTest, PublicActionsTest, EndpointsTest and
 * EndpointGuardsTest.
 */
export const authorRoleBundle: IrBundle = {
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
      // The media library, whose files an Author reads and changes only where it uploaded them.
      { name: "File", kind: "collection", builtin: "file", fields: [] },
      {
        name: "Story",
        kind: "collection",
        names: { plural: "Stories" },
        options: { draftPublish: true },
        fields: [{ type: "string", name: "title", required: true }],
      },
      {
        name: "Memo",
        kind: "collection",
        names: { plural: "Memos" },
        // Its router's find and findOne set auth: false (PublicActionsTest).
        options: { publicApiActions: ["list", "read"] },
        fields: [{ type: "string", name: "title", required: true }],
      },
      // An account's own profile: its owner is required and filled by the grant's assign, so a
      // client never names it (AuthorRoleTest).
      {
        name: "Profile",
        kind: "collection",
        names: { plural: "Profiles" },
        fields: [
          { type: "string", name: "displayName", required: true },
          { type: "text", name: "bio" },
          { type: "boolean", name: "marketingOptIn" },
          {
            type: "relation",
            name: "owner",
            relationKind: "manyToOne",
            target: "User",
            required: true,
          },
        ],
      },
    ],
    components: [],
    // Strapi custom routes beside Memo: one its users may call, in a middleware, one anyone may
    // (EndpointsTest),
    // two browsers on any origin call on one path, one behind every declared guard and one with
    // other request headers, and one whose path parameter is named endpoint (EndpointGuardsTest).
    endpoints: [
      {
        name: "MemoPin",
        contentType: "Memo",
        method: "POST",
        path: "/memos/:id/pin",
        throttle: { perMinute: 30, per: "account" },
        middlewares: ["MemoAudit"],
      },
      { name: "MemoCount", contentType: "Memo", method: "GET", path: "/memos/count", public: true },
      {
        name: "MemoIngest",
        contentType: "Memo",
        method: "POST",
        path: "/memos/ingest",
        public: true,
        throttle: { perMinute: 5 },
        maxBodyBytes: 64,
        accepts: ["application/json", "text/plain"],
        crossOrigin: { headers: ["Content-Type", "X-Memo-Key"] },
      },
      {
        name: "MemoRestate",
        contentType: "Memo",
        method: "PUT",
        path: "/memos/ingest",
        public: true,
        crossOrigin: { headers: ["Content-Type", "X-Memo-Version"] },
      },
      {
        name: "MemoTally",
        contentType: "Memo",
        method: "GET",
        path: "/memos/:endpoint/tally",
        public: true,
        throttle: { perMinute: 2 },
      },
    ],
  },
  roles: [
    {
      name: "editor",
      admin: true,
      grants: [
        { contentType: "Story", actions: ["create", "read", "update", "delete", "publish"] },
        { contentType: "Memo", actions: ["create", "read", "update", "delete"] },
        { contentType: "File", actions: ["create", "read", "update", "delete"] },
      ],
    },
    {
      name: "author",
      admin: true,
      grants: [
        {
          contentType: "Story",
          actions: ["create", "read", "update", "delete", "publish"],
          condition: isCreator,
        },
        {
          contentType: "Memo",
          actions: ["create", "read", "update", "delete"],
          condition: isCreator,
        },
        { contentType: "File", actions: ["create"] },
        { contentType: "File", actions: ["read", "update", "delete"], condition: isCreator },
      ],
    },
    // A role whose accounts share their memos (admin::has-same-role-as-creator).
    {
      name: "reviewer",
      admin: true,
      grants: [
        { contentType: "Memo", actions: ["create"] },
        { contentType: "Memo", actions: ["read", "update"], condition: sharesRole },
      ],
    },
    // The content API's users read every story: an admin role's condition is not theirs.
    {
      name: "authenticated",
      grants: [
        { contentType: "Story", actions: ["read"] },
        {
          contentType: "Profile",
          actions: ["create", "read", "update"],
          condition: isOwner,
          assign: { owner: "user.id" },
        },
      ],
      endpoints: ["MemoPin"],
    },
  ],
};
