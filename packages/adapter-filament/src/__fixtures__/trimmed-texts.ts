import type { IrBundle } from "@camis/permissions";

/**
 * Texts stated as trimmed, on the entry, in a component of each kind and as an upsert's key, and a pattern naming
 * characters beyond U+FFFF (issue #160). CI's text-columns job overlays it (scripts/overlay.ts
 * --bundle trimmed-texts) and runs TrimmedTextTest, which writes them through the Strapi API style,
 * its MCP tools and the admin form.
 */
export const trimmedTextsBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Station",
        kind: "collection",
        // A display name, served in kebab-case.
        names: { plural: "Pump Stations" },
        fields: [
          { type: "string", name: "title", required: true, trim: true, pattern: "^[a-zà-ü ]+$" },
          { type: "string", name: "code", unique: true, trim: true },
          { type: "text", name: "note", trim: true, maxLength: 4 },
          { type: "email", name: "contact", trim: true },
          { type: "string", name: "raw" },
          { type: "string", name: "mood", pattern: "^[😀-😎]+$" },
          { type: "component", name: "seo", component: "Seo", repeatable: false },
          { type: "component", name: "links", component: "Link", repeatable: true },
        ],
      },
      {
        name: "Sensor",
        kind: "collection",
        options: { upsertBy: "serial" },
        fields: [
          { type: "string", name: "serial", required: true, unique: true, trim: true },
          { type: "string", name: "label" },
        ],
      },
    ],
    components: [
      { name: "Seo", fields: [{ type: "string", name: "heading", trim: true }] },
      { name: "Link", fields: [{ type: "string", name: "label", required: true, trim: true }] },
    ],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        { contentType: "Station", actions: ["create", "read", "update", "delete"] },
        { contentType: "Sensor", actions: ["create", "read", "update"] },
      ],
    },
  ],
};
