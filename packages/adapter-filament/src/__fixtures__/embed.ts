import type { IrBundle } from "@camis/permissions";

/**
 * A host Laravel app's own tables, described for a panel camis embeds into it: the users the
 * host authenticates (their role a column), and a type whose author is one of them.
 */
export const embedBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "User",
        kind: "collection",
        builtin: "user",
        fields: [{ type: "string", name: "name" }],
      },
      {
        name: "Test",
        kind: "collection",
        fields: [
          { type: "string", name: "title", required: true },
          { type: "enumeration", name: "visibility", values: ["private", "public"] },
          { type: "relation", name: "author", relationKind: "manyToOne", target: "User" },
        ],
      },
    ],
    components: [],
  },
  roles: [
    {
      name: "admin",
      admin: true,
      grants: [{ contentType: "Test", actions: ["read", "update", "delete"] }],
    },
    {
      name: "teacher",
      grants: [
        {
          contentType: "Test",
          actions: ["read"],
          condition: {
            kind: "eq",
            left: { kind: "var", name: "record.authorId" },
            right: { kind: "var", name: "user.id" },
          },
        },
      ],
    },
  ],
};

export const embedOptions = {
  projectName: "classroom",
  embed: { panel: "panel", middleware: ["verified", "active", "admin"], roleAttribute: "role" },
} as const;
