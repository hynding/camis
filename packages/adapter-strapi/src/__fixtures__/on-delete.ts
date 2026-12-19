import type { IrBundle } from "@camis/permissions";

/**
 * What deleting a property does to what links to it (issues #100 and #155, onDelete): its events go
 * with it (cascade), a contract keeps it from being deleted (restrict), and a visit is left without
 * it (setNull). A contract also goes with the event it names (cascade): the relations apply in the
 * order they are declared, so a property whose event a contract names loses the contract with the
 * event before the contract's restrict is read. The `owner` role may delete properties and nothing
 * else: a cascade deletes the property's events whatever the caller's grants on events, as the
 * option states. Cascades may form a cycle: a task goes with its parent task, and a task and its
 * milestone each go with the other, so a delete must reach each entry once. The same IR as the
 * Filament target's on-delete fixture (adapters share no files), so both targets answer the same
 * requests alike; CI's strapi-enforcement-boot job boots it (scripts/on-delete-smoke.ts).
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
          {
            type: "relation",
            name: "event",
            relationKind: "manyToOne",
            target: "Event",
            onDelete: "cascade",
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
      {
        name: "Task",
        kind: "collection",
        names: { plural: "Tasks" },
        fields: [
          { type: "string", name: "title" },
          {
            type: "relation",
            name: "parent",
            relationKind: "manyToOne",
            target: "Task",
            onDelete: "cascade",
          },
          {
            type: "relation",
            name: "milestone",
            relationKind: "manyToOne",
            target: "Milestone",
            onDelete: "cascade",
          },
        ],
      },
      {
        name: "Milestone",
        kind: "collection",
        names: { plural: "Milestones" },
        fields: [
          { type: "string", name: "name" },
          {
            type: "relation",
            name: "task",
            relationKind: "manyToOne",
            target: "Task",
            onDelete: "cascade",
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
        { contentType: "Task", actions: ["create", "read", "update", "delete"] },
        { contentType: "Milestone", actions: ["create", "read", "update", "delete"] },
      ],
    },
    { name: "owner", grants: [{ contentType: "Property", actions: ["read", "delete"] }] },
  ],
};
