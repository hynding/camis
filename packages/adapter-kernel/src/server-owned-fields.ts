import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

/**
 * One gap per field the server alone writes (`writable: false`), for a target that lets something
 * else write it; `consequence` says what ("the Express target takes a client's value for it").
 * Only a content type's own fields can be such a field (ir-core's invariants).
 */
export const serverOwnedFieldGaps = (doc: IrDocument, consequence: string): CapabilityGap[] =>
  doc.contentTypes.flatMap((ct) =>
    ct.fields
      .filter((f) => f.writable === false)
      .map(
        (f): CapabilityGap => ({
          feature: "serverOwnedField",
          location: { contentType: ct.name, field: f.name },
          severity: "downgrade",
          message: `"${f.name}" is written by the server alone (writable: false); ${consequence}`,
        }),
      ),
  );
