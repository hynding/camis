import type { CapabilityGap, IrDocument } from "@camis/ir-schema";
import type { Role } from "@camis/permissions";
import { projectFilamentPermissions } from "./permissions/project";

const gap = (contentType: string, rule: string, message: string): CapabilityGap => ({
  feature: "laravelApiCondition",
  location: { contentType, rule },
  severity: "error",
  message,
});

/**
 * The read and create conditions the Laravel API style leaves out: its index lists every row and
 * its store has no entry to check, so a non-admin role holding either under a condition would be
 * served every row, or any create. Each is an error, as the action alone opens what the condition
 * closes; the Strapi API style enforces both.
 */
export const laravelApiConditionGaps = (doc: IrDocument, roles: Role[]): CapabilityGap[] => {
  const admins = new Set(roles.filter((r) => r.admin === true).map((r) => r.name));
  const projection = projectFilamentPermissions(doc, roles);
  const restricted = (names: readonly string[]): string[] =>
    names.filter((name) => !admins.has(name));
  const gaps: CapabilityGap[] = [];
  for (const policy of projection.policies) {
    const store = policy.methods.find((m) => m.method === "store");
    for (const role of restricted(store?.conditions?.flatMap((g) => g.roles) ?? []))
      gaps.push(
        gap(
          policy.contentType,
          role,
          `role "${role}" creates "${policy.contentType}" under a condition, which the Laravel API style does not check (it creates without an entry to check it on); use apiStyle "strapi"`,
        ),
      );
    const read = projection.apiReadScopes.get(policy.contentType);
    for (const role of restricted(read?.conditions.flatMap((g) => g.roles) ?? []))
      gaps.push(
        gap(
          policy.contentType,
          role,
          `role "${role}" reads "${policy.contentType}" under a condition, which the Laravel API style's list does not apply (it lists every row); use apiStyle "strapi"`,
        ),
      );
  }
  return gaps;
};
