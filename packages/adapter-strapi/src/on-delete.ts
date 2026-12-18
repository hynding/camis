import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

/**
 * A relation's restrict or cascade onDelete, which Strapi cannot apply: its relations are rows of
 * link tables that go with either entry, so deleting the linked entry unlinks its dependents (what
 * setNull states) and nothing refuses that delete or takes the dependents with it.
 */
export const strapiOnDeleteGaps = (doc: IrDocument): CapabilityGap[] =>
  doc.contentTypes.flatMap((ct) =>
    ct.fields.flatMap((f): CapabilityGap[] =>
      f.type === "relation" && (f.onDelete === "restrict" || f.onDelete === "cascade")
        ? [
            {
              feature: "onDelete",
              location: { contentType: ct.name, field: f.name },
              severity: "error",
              message: `"${f.name}" states onDelete: ${f.onDelete}, which Strapi cannot apply: it keeps relations in link tables, so deleting the linked entry only unlinks it`,
            },
          ]
        : [],
    ),
  );
