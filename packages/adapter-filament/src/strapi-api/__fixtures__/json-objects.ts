import type { IrBundle } from "@camis/permissions";

/**
 * A json field holding any JSON value, answered as it was stored (issue #139): an empty object is
 * not an empty list, nor is an object whose keys run 0, 1, ... a list, at any depth. Layout holds a
 * json field of its own, in a single component (`frame`), in a repeatable's items (`panels`), in a
 * repeatable inside each of those (`tabs`) and in a dynamic zone's items (`blocks`); Board, with
 * draft and publish, holds one its published version copies. Layout's `limits` is bounded at 32
 * bytes of UTF-8 JSON (maxBytes, issue #100), in its panels' items as `caps`. CI's json-objects job overlays it
 * (scripts/overlay.ts --bundle json-objects) and runs JsonObjectsTest on SQLite, MySQL and
 * PostgreSQL.
 */
export const jsonObjectsBundle: IrBundle = {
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
        name: "Layout",
        kind: "collection",
        names: { plural: "Layouts" },
        fields: [
          { type: "string", name: "title", required: true },
          { type: "json", name: "value" },
          { type: "json", name: "limits", maxBytes: 32 },
          { type: "component", name: "frame", component: "Panel", repeatable: false },
          { type: "component", name: "panels", component: "Panel", repeatable: true },
          { type: "dynamicZone", name: "blocks", components: ["Panel"] },
        ],
      },
      {
        name: "Board",
        kind: "collection",
        names: { plural: "Boards" },
        options: { draftPublish: true },
        fields: [
          { type: "string", name: "title", required: true },
          { type: "json", name: "value" },
        ],
      },
    ],
    components: [
      {
        name: "Panel",
        fields: [
          { type: "string", name: "label" },
          { type: "json", name: "settings" },
          { type: "json", name: "caps", maxBytes: 32 },
          { type: "component", name: "tabs", component: "Tab", repeatable: true },
        ],
      },
      { name: "Tab", fields: [{ type: "json", name: "state" }] },
    ],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        { contentType: "Layout", actions: ["create", "read", "update", "delete"] },
        { contentType: "Board", actions: ["create", "read", "update", "publish"] },
      ],
    },
  ],
};
