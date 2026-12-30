import type { IrBundle } from "@camis/permissions";

/**
 * Bounds a numeric field states in the IR (issue #117): min only, max only, both, negative and
 * fractional bounds, an unbounded field, and a decimal edited as text with stated digits.
 */
export const numericBoundsBundle: IrBundle = {
  document: {
    version: 1,
    contentTypes: [
      {
        name: "Entry",
        kind: "collection",
        names: { plural: "Entries" },
        fields: [
          { type: "integer", name: "count", required: true, default: 0, min: 0 },
          { type: "integer", name: "rating", min: 1, max: 5 },
          { type: "bigInteger", name: "views", max: 1000000000000 },
          { type: "float", name: "score", min: -1.5, max: 1.5 },
          { type: "decimal", name: "price", min: 0, max: 999.99 },
          { type: "integer", name: "unbounded" },
        ],
      },
    ],
    components: [],
  },
  roles: [
    {
      name: "authenticated",
      grants: [{ contentType: "Entry", actions: ["create", "read", "update", "delete"] }],
    },
  ],
};
