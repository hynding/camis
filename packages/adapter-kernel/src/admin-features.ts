import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

/** The admin features a target does not generate, by IR feature. */
export type AdminFeature =
  | "help"
  | "hostEnum"
  | "actions"
  | "lists"
  | "pages"
  | "requiredWhen"
  | "label";

/**
 * A downgrade per use of an admin feature the target's admin lacks: help text (not shown), an
 * enumeration's host source (its IR values are offered), an admin action (not offered), a field
 * required while a switch is on (left optional).
 */
export const adminFeatureGaps = (
  doc: IrDocument,
  target: string,
  lacks: readonly AdminFeature[],
): CapabilityGap[] => {
  const gaps: CapabilityGap[] = [];
  for (const ct of doc.contentTypes) {
    for (const f of ct.fields) {
      if (lacks.includes("help") && "help" in f && f.help !== undefined)
        gaps.push({
          feature: "adminHelp",
          location: { contentType: ct.name, field: f.name },
          severity: "downgrade",
          message: `${target}'s admin shows no help text under a field`,
        });
      if (lacks.includes("requiredWhen") && "requiredWhen" in f && f.requiredWhen !== undefined)
        gaps.push({
          feature: "adminRequiredWhen",
          location: { contentType: ct.name, field: f.name },
          severity: "downgrade",
          message: `${target}'s admin leaves "${f.name}" optional while "${f.requiredWhen.on}" is on`,
        });
      if (lacks.includes("label") && "label" in f && f.label !== undefined)
        gaps.push({
          feature: "adminLabel",
          location: { contentType: ct.name, field: f.name },
          severity: "downgrade",
          message: `${target}'s admin names "${f.name}" by its name, not "${f.label}"`,
        });
      if (lacks.includes("hostEnum") && f.type === "enumeration" && f.source !== undefined)
        gaps.push({
          feature: "hostEnum",
          location: { contentType: ct.name, field: f.name },
          severity: "downgrade",
          message: `${target} has no enumeration of a host app to read: its admin offers the IR's values`,
        });
    }
    if (lacks.includes("actions"))
      for (const a of ct.actions ?? [])
        gaps.push({
          feature: "adminAction",
          location: { contentType: ct.name },
          severity: "downgrade",
          message: `${target}'s admin does not offer the action "${a.name}": run ${a.handler}'s work another way`,
        });
    if (lacks.includes("lists") && (ct.list !== undefined || ct.detail !== undefined))
      gaps.push({
        feature: "adminList",
        location: { contentType: ct.name },
        severity: "downgrade",
        message: `${target}'s admin lists and opens "${ct.name}" its own way: the IR's list and detail view are not applied`,
      });
  }
  if (lacks.includes("pages") && ((doc.pages ?? []).length > 0 || (doc.widgets ?? []).length > 0))
    gaps.push({
      feature: "adminPages",
      location: {},
      severity: "downgrade",
      message: `${target}'s admin has no pages or widgets of the IR's: their data hooks are not run`,
    });
  return gaps;
};
