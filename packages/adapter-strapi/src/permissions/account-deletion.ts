import { readFileSync } from "node:fs";
import { withMarker, type GeneratedFile } from "@camis/adapter-kernel";
import type { CapabilityGap, IrDocument } from "@camis/ir-schema";
import { ownedRelations, type Role } from "@camis/permissions";
import { strapiNames } from "@camis/strapi-schema";

export const ACCOUNT_DELETION_PATH = "src/permissions/account-deletion.ts";

/** users-permissions' action for DELETE /api/users/me, which the extension routes. */
export const ACCOUNT_DELETION_ACTION = "plugin::users-permissions.user.destroyMe";

/** The role users-permissions gives a new account unless an administrator picks another. */
const NEW_ACCOUNT_ROLE = "authenticated";

export interface AccountDeletionPlan {
  /** Each owned type's uid → the attributes its grants assign; undefined: the route is not served. */
  owned: Record<string, readonly string[]> | undefined;
  files: GeneratedFile[];
  gaps: CapabilityGap[];
}

const gap = (feature: string, message: string): CapabilityGap => ({
  feature,
  location: {},
  severity: "downgrade",
  message,
});

/**
 * DELETE /api/users/me on Strapi: served once the IR has roles, whose bootstrap grants its action.
 * What Strapi cannot hold to the IR is reported: an administrator's delete, which leaves the rows,
 * and a new account's role when the IR does not name it.
 */
export const accountDeletionPlan = (doc: IrDocument, roles: Role[]): AccountDeletionPlan => {
  if (roles.length === 0)
    return {
      owned: undefined,
      files: [],
      gaps: [
        gap(
          "accountDeletion",
          "no role is declared, so no role may be granted DELETE /api/users/me and it is not served: a user cannot delete their own account",
        ),
      ],
    };
  const byName = new Map(doc.contentTypes.map((ct) => [ct.name, ct]));
  const owned = Object.fromEntries(
    [...ownedRelations(doc, roles)].map(([name, fields]) => [
      strapiNames(byName.get(name)!).uid,
      fields,
    ]),
  );
  const gaps: CapabilityGap[] = [];
  if (Object.keys(owned).length > 0)
    gaps.push(
      gap(
        "accountDeletionAdminDelete",
        "an administrator's delete of a user (the admin panel, DELETE /api/users/:id) is Strapi's own and leaves the rows the user owns without an owner; only DELETE /api/users/me deletes them",
      ),
    );
  if (!roles.some((role) => role.name === NEW_ACCOUNT_ROLE))
    gaps.push(
      gap(
        "accountDeletionRole",
        `users-permissions gives a new account the "${NEW_ACCOUNT_ROLE}" role, which the IR does not declare, so no grant gives it ${ACCOUNT_DELETION_ACTION}: its users cannot delete their own accounts until an administrator grants it`,
      ),
    );
  return {
    owned,
    files: [
      {
        path: ACCOUNT_DELETION_PATH,
        content: withMarker(
          readFileSync(new URL("./runtime/account-deletion.ts", import.meta.url), "utf8"),
        ),
      },
    ],
    gaps,
  };
};
