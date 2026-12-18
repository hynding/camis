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

/** A viewing at the account's own property that is not held back: publishing is stricter than updating. */
const publishableViewing: Expression = {
  kind: "and",
  args: [
    ownsEventProperty,
    {
      kind: "ne",
      left: { kind: "var", name: "record.title" },
      right: { kind: "lit", value: "embargoed" },
    },
  ],
};

/** The signed-in account owns the task's parent: a relation path back to the same type. */
export const ownsParentTask: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.parent.ownerId" },
  right: caller,
};

/**
 * A condition one owning relation deep (issue #99): an account reads, edits and deletes the events
 * of the properties it owns, and creates one only at a property it owns. Every account sees every
 * property (a directory), so linking an event to another's property is refused by the condition,
 * not by the link. CI's relation-conditions job overlays it (scripts/overlay.ts --bundle
 * relation-conditions) and runs RelationConditionsTest. A task is read under its parent's owner, a
 * relation to the type itself, whose table Laravel aliases in a relation's subquery. A viewing is
 * an event that keeps a draft and a published version, written through the versioned path. A
 * steward is an admin role held to the same condition in the admin panel and its MCP tools: it
 * reads every viewing but updates, discards and deletes only those at its own properties, and
 * publishes or unpublishes only those of them not titled "embargoed". Every admin picker of events
 * (a booking's, an agenda's to-many, a slot's in a repeatable, a single component and a dynamic
 * zone, a property's inverse) offers only the events it reads, while an entry already linked to one
 * it cannot read saves unchanged. A zone's leg holds an event and stops (slots) of its own, so a
 * picker inside a zone item is matched to that item alone, whatever its stops' keys name. Moving an event through a property's inverse picker is an update
 * of the event, checked as one.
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
      {
        name: "Viewing",
        kind: "collection",
        names: { plural: "Viewings" },
        options: { draftPublish: true },
        fields: [
          { type: "string", name: "title", required: true },
          { type: "relation", name: "property", relationKind: "manyToOne", target: "Property" },
        ],
      },
      {
        name: "Booking",
        kind: "collection",
        names: { plural: "Bookings" },
        fields: [
          { type: "string", name: "note", required: true },
          { type: "relation", name: "event", relationKind: "manyToOne", target: "Event" },
        ],
      },
      {
        name: "Agenda",
        kind: "collection",
        names: { plural: "Agendas" },
        fields: [
          { type: "string", name: "title", required: true },
          { type: "relation", name: "events", relationKind: "manyToMany", target: "Event" },
          { type: "component", name: "slots", component: "Slot", repeatable: true },
          { type: "component", name: "lead", component: "Slot", repeatable: false },
          { type: "dynamicZone", name: "blocks", components: ["Slot", "Leg"] },
        ],
      },
      {
        name: "Task",
        kind: "collection",
        names: { plural: "Tasks" },
        fields: [
          { type: "string", name: "title", required: true },
          { type: "relation", name: "owner", relationKind: "manyToOne", target: "User" },
          { type: "relation", name: "parent", relationKind: "manyToOne", target: "Task" },
        ],
      },
    ],
    components: [
      {
        name: "Slot",
        fields: [
          { type: "string", name: "label" },
          { type: "relation", name: "event", relationKind: "manyToOne", target: "Event" },
        ],
      },
      {
        name: "Leg",
        fields: [
          { type: "string", name: "label" },
          { type: "relation", name: "event", relationKind: "manyToOne", target: "Event" },
          { type: "component", name: "stops", component: "Slot", repeatable: true },
        ],
      },
    ],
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
        {
          contentType: "Viewing",
          actions: ["create", "read", "update"],
          condition: ownsEventProperty,
        },
        { contentType: "Task", actions: ["read"], condition: ownsParentTask },
      ],
    },
    {
      name: "steward",
      admin: true,
      grants: [
        { contentType: "Property", actions: ["read", "update"] },
        {
          contentType: "Event",
          actions: ["create", "read", "update", "delete"],
          condition: ownsEventProperty,
        },
        { contentType: "Viewing", actions: ["read"] },
        {
          contentType: "Viewing",
          actions: ["update", "delete"],
          condition: ownsEventProperty,
        },
        { contentType: "Viewing", actions: ["publish"], condition: publishableViewing },
        { contentType: "Booking", actions: ["create", "read", "update", "delete"] },
        { contentType: "Agenda", actions: ["create", "read", "update", "delete"] },
      ],
    },
  ],
};
