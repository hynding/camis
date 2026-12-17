import type { Expression } from "@camis/expr";
import type { IrBundle } from "@camis/permissions";

const caller: Expression = { kind: "var", name: "user.id" };

/** The signed-in account owns the property. */
export const ownsProperty: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.ownerId" },
  right: caller,
};

/** The signed-in account owns the property the event is held at (issue #99). */
export const ownsEventProperty: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.property.ownerId" },
  right: caller,
};

/**
 * A condition one owning relation deep (issue #99): an account reads, edits and deletes the events
 * of the properties it owns, and creates one only at a property it owns. Every account sees every
 * property (a directory), so linking an event to another's property is refused by the condition,
 * not by the link. CI's relation-conditions job overlays it (scripts/overlay.ts --bundle
 * relation-conditions) and runs RelationConditionsTest.
 */
export const relationConditionsBundle: IrBundle = {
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
        fields: [
          { type: "string", name: "name", required: true },
          { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
        ],
      },
      {
        name: "Event",
        kind: "collection",
        names: { plural: "Events" },
        fields: [
          { type: "string", name: "title", required: true },
          {
            type: "relation",
            name: "property",
            relationKind: "manyToOne",
            target: "Property",
            inverse: "events",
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
        { contentType: "Property", actions: ["read"] },
        {
          contentType: "Property",
          actions: ["create", "update", "delete"],
          condition: ownsProperty,
          assign: { owner: "user.id" },
        },
        {
          contentType: "Event",
          actions: ["create", "read", "update", "delete"],
          condition: ownsEventProperty,
        },
      ],
    },
  ],
};
