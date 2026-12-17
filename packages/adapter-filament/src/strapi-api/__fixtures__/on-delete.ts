import type { IrBundle } from "@camis/permissions";

/**
 * What deleting a property does to what links to it (issue #100, onDelete): its events go with it
 * (cascade), a contract keeps it from being deleted (restrict), and a visit is left without it
 * (setNull). An event holds a file, which goes with it. The `owner` role may delete properties and
 * nothing else: a cascade deletes the property's events whatever the caller's grants on events,
 * as the option states. CI's on-delete job overlays it (scripts/overlay.ts --bundle on-delete) and
 * runs OnDeleteTest on SQLite, MySQL and PostgreSQL.
 */
export const onDeleteBundle: IrBundle = {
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
        name: "Property",
        kind: "collection",
        names: { plural: "Properties" },
        fields: [{ type: "string", name: "name", required: true }],
      },
      {
        name: "Event",
        kind: "collection",
        names: { plural: "Events" },
        fields: [
          { type: "string", name: "title" },
          { type: "media", name: "photo" },
          {
            type: "relation",
            name: "property",
            relationKind: "manyToOne",
            target: "Property",
            onDelete: "cascade",
          },
        ],
      },
      {
        name: "Contract",
        kind: "collection",
        names: { plural: "Contracts" },
        fields: [
          { type: "string", name: "reference" },
          {
            type: "relation",
            name: "property",
            relationKind: "manyToOne",
            target: "Property",
            onDelete: "restrict",
          },
        ],
      },
      {
        name: "Visit",
        kind: "collection",
        names: { plural: "Visits" },
        fields: [
          { type: "string", name: "note" },
          {
            type: "relation",
            name: "property",
            relationKind: "manyToOne",
            target: "Property",
            onDelete: "setNull",
          },
        ],
      },
    ],
    components: [],
  },
  roles: [
    {
      name: "authenticated",
      grants: [
        { contentType: "Property", actions: ["create", "read", "update", "delete"] },
        { contentType: "Event", actions: ["create", "read", "update", "delete"] },
        { contentType: "Contract", actions: ["create", "read", "update", "delete"] },
        { contentType: "Visit", actions: ["create", "read", "update", "delete"] },
      ],
    },
    { name: "owner", grants: [{ contentType: "Property", actions: ["read", "delete"] }] },
  ],
};
