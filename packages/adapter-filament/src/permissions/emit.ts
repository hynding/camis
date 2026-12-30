import type { GeneratedFile, StorageLayout } from "@camis/adapter-kernel";
import type { CapabilityGap, ContentType, IrDocument } from "@camis/ir-schema";
import type { Role } from "@camis/permissions";
import { actionPolicyMethods } from "./action-methods";
import { emitPolicy, type RoleSource } from "./policy";
import { projectFilamentPermissions } from "./project";
import { emitPublicRole } from "./public-role";
import { emitRing1File } from "./ring1";
import { emitSeeder } from "./seeder";

export interface PermissionEmission {
  files: GeneratedFile[];
  gaps: CapabilityGap[];
}

/**
 * Policies (and Ring1 behind them) are emitted on every layout. The Spatie seeder is not: a Strapi
 * database has no permission tables to seed, and the policies gate on the user's `up_roles` type
 * instead — so seeding one would create rows Strapi does not know about and nothing ever reads.
 * `guests` (see `emitPolicy`) also emits the public role's check.
 */
export const emitPermissions = (
  doc: IrDocument,
  roles: Role[],
  layout: StorageLayout = "laravel",
  guests = false,
  /** The target records who created an entry (the Strapi API style's createdBy). */
  creators = false,
  /** The target serves Strapi's plugin services (the Strapi API style's locales, email, roles). */
  services = false,
  /** A panel embedded in a host reads roles from the host's users: no Spatie tables to seed. */
  hostRoles = false,
): PermissionEmission => {
  if (roles.length === 0) return { files: [], gaps: [] };
  const byName = new Map(doc.contentTypes.map((ct) => [ct.name, ct]));
  const projection = projectFilamentPermissions(doc, roles, { creators, services });
  const { permissionKeys, roleGrants } = projection;
  // Each admin action is a method of its type's policy, read by the admin as a Gate ability.
  const policies = projection.policies.map((spec) => {
    const ct = byName.get(spec.contentType);
    return ct?.actions === undefined
      ? spec
      : { ...spec, methods: [...spec.methods, ...actionPolicyMethods(spec, ct)] };
  });
  // Only the Strapi database layout's list scope keeps one condition per type; the Laravel
  // layout's scopes each role to its own.
  const gaps =
    layout === "strapi"
      ? projection.gaps
      : projection.gaps.filter((g) => g.feature !== "conditionConflict");
  const files: GeneratedFile[] =
    layout === "strapi" || hostRoles
      ? []
      : [
          {
            path: "database/seeders/RolePermissionSeeder.php",
            content: emitSeeder(permissionKeys, roleGrants),
          },
        ];
  for (const spec of policies) {
    files.push({
      path: `app/Policies/${spec.model}Policy.php`,
      content: emitPolicy(
        spec,
        byName.get(spec.contentType) as ContentType,
        layout,
        guests,
        doc.contentTypes,
        ...(hostRoles ? (["host"] as RoleSource[]) : []),
      ),
    });
  }
  if (guests) files.push({ path: "app/Support/PublicRole.php", content: emitPublicRole() });
  if (policies.some((p) => p.methods.some((m) => m.conditions !== undefined))) {
    files.push({ path: "app/Support/Ring1.php", content: emitRing1File() });
  }
  return { files, gaps };
};
