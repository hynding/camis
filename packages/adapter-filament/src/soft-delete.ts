import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

export interface SoftDeletePlan {
  /** The content types whose rows a delete stamps deleted_at instead of removing. */
  readonly soft: ReadonlySet<string>;
  readonly gaps: readonly CapabilityGap[];
}

/**
 * Which content types keep a deleted entry's row (Eloquent's SoftDeletes, so every read, the APIs'
 * and the admin's, leaves it out). On Strapi's own tables the Strapi app deletes the row, so the
 * option is dropped there; a document whose rows are its draft and published versions, or its
 * locales, cannot have one row deleted and another kept, so the two are refused together.
 */
export const softDeletePlan = (
  doc: IrDocument,
  storage: "laravel" | "strapi",
  sharedRows: (contentType: string) => boolean,
): SoftDeletePlan => {
  const soft = new Set<string>();
  const gaps: CapabilityGap[] = [];
  for (const ct of doc.contentTypes) {
    if (ct.options?.softDelete !== true) continue;
    if (storage === "strapi") {
      gaps.push({
        feature: "softDelete",
        location: { contentType: ct.name },
        severity: "downgrade",
        message: `Strapi's own tables have no soft delete: deleting a "${ct.name}" entry removes its row.`,
      });
    } else if (sharedRows(ct.name)) {
      gaps.push({
        feature: "softDelete",
        location: { contentType: ct.name },
        severity: "error",
        message: `"${ct.name}" keeps a document in several rows (draft and published, or one per locale), which softDelete cannot stamp one at a time: turn one of the two options off.`,
      });
    } else {
      soft.add(ct.name);
    }
  }
  return { soft, gaps };
};
