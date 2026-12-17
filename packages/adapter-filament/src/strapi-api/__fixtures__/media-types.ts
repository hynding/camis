import type { IrBundle } from "@camis/permissions";

/**
 * Media fields that take only some types of file (issue #100, mimeTypes): a claim's scan is a PDF
 * or any image, its photos PNGs, and each receipt item's copy a PDF. CI's media-types job overlays
 * it (scripts/overlay.ts --bundle media-types) and runs MediaTypesTest on SQLite, MySQL and
 * PostgreSQL.
 */
export const mediaTypesBundle: IrBundle = {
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
      { name: "File", kind: "collection", builtin: "file", fields: [] },
      {
        name: "Claim",
        kind: "collection",
        names: { plural: "Claims" },
        fields: [
          { type: "string", name: "title" },
          { type: "media", name: "scan", mimeTypes: ["application/pdf", "image/*"] },
          { type: "media", name: "photos", multiple: true, mimeTypes: ["image/png"] },
          { type: "component", name: "receipts", component: "Receipt", repeatable: true },
        ],
      },
    ],
    components: [
      {
        name: "Receipt",
        fields: [
          { type: "string", name: "shop" },
          { type: "media", name: "copy", mimeTypes: ["application/pdf"] },
        ],
      },
    ],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        { contentType: "Claim", actions: ["create", "read", "update", "delete"] },
        { contentType: "File", actions: ["create", "read", "update", "delete"] },
      ],
    },
  ],
};
