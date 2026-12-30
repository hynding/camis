import type { CapabilityGap, ContentType, IrDocument } from "@camis/ir-schema";

/** The project's own types: `builtinUserGaps` reports a rule the target's users do not apply. */
const ownTypes = (doc: IrDocument): ContentType[] =>
  doc.contentTypes.filter((ct) => ct.builtin === undefined);

/**
 * One gap per field the server alone writes (`writable: false`), for a target that lets something
 * else write it; `consequence` says what ("the Express target takes a client's value for it").
 * Only a content type's own fields can be such a field (ir-core's invariants).
 */
export const serverOwnedFieldGaps = (doc: IrDocument, consequence: string): CapabilityGap[] =>
  ownTypes(doc).flatMap((ct) =>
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

/**
 * One gap per field a client gives only when its entry is created (`writable: "create"`), for a
 * target where something can still change it; `consequence` says what.
 */
export const createOnlyFieldGaps = (doc: IrDocument, consequence: string): CapabilityGap[] =>
  ownTypes(doc).flatMap((ct) =>
    ct.fields
      .filter((f) => f.writable === "create")
      .map(
        (f): CapabilityGap => ({
          feature: "createOnlyField",
          location: { contentType: ct.name, field: f.name },
          severity: "downgrade",
          message: `"${f.name}" is given only when its entry is created (writable: "create"); ${consequence}`,
        }),
      ),
  );
