import type { Expression } from "@camis/expr";
import type { IrBundle } from "@camis/permissions";
import { ownsEventProperty, relationConditionsBundle } from "./relation-conditions";

/** The signed-in account owns the property the plaque hangs at. */
export const ownsPlaqueProperty: Expression = {
  kind: "eq",
  left: { kind: "var", name: "record.property.ownerId" },
  right: { kind: "var", name: "user.id" },
};

const base = relationConditionsBundle;

/**
 * The relation-conditions fixture with every role reading each event outright but creating,
 * updating and deleting only those at its own properties, so a link written from the side that
 * holds no key (a property's `events`, its one-to-one `plaque`, an event's `agendas`) is where a
 * write could move a row the account reads but may not update. A plaque hangs at one property,
 * read by all and updated by the owner of that property. An agenda lists events (its own side),
 * which an event lists back as its `agendas`; accounts read agendas but update none. CI's
 * inverse-writes job overlays it (scripts/overlay.ts --bundle inverse-writes) and runs
 * InverseWritesTest.
 */
export const inverseWritesBundle: IrBundle = {
  document: {
    ...base.document,
    contentTypes: [
      ...base.document.contentTypes.map((ct) =>
        ct.name !== "Agenda"
          ? ct
          : {
              ...ct,
              fields: ct.fields.map((f) =>
                f.type === "relation" && f.name === "events" ? { ...f, inverse: "agendas" } : f,
              ),
            },
      ),
      {
        name: "Plaque",
        kind: "collection",
        names: { plural: "Plaques" },
        fields: [
          { type: "string", name: "text", required: true },
          {
            type: "relation",
            name: "property",
            relationKind: "oneToOne",
            target: "Property",
            inverse: "plaque",
          },
        ],
      },
    ],
  },
  roles: base.roles.map((role) => ({
    ...role,
    grants: [
      ...role.grants.flatMap((grant) =>
        grant.contentType !== "Event"
          ? [grant]
          : [
              { contentType: "Event", actions: ["read" as const] },
              {
                contentType: "Event",
                actions: grant.actions.filter((a) => a !== "read"),
                condition: ownsEventProperty,
              },
            ],
      ),
      ...(role.admin === true
        ? []
        : [
            { contentType: "Agenda", actions: ["read" as const] },
            { contentType: "Plaque", actions: ["read" as const] },
            {
              contentType: "Plaque",
              actions: ["create" as const, "update" as const, "delete" as const],
              condition: ownsPlaqueProperty,
            },
          ]),
    ],
  })),
};
