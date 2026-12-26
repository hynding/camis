import type { CapabilityGap } from "@camis/ir-schema";
import type { Role } from "./model";

// What a target reports of its content API's tokens. One stands for no role and no user, so no
// condition of a role's can be decided for it, and nothing names it as an entry's owner.

export const tokenGap = (message: string, contentType?: string): CapabilityGap => ({
  feature: "apiCustomToken",
  location: contentType === undefined ? {} : { contentType },
  severity: "downgrade",
  message,
});

const quoted = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(", ");

/** The types some role of the API holds under a condition; an admin role's is the admin panel's. */
export const typesUnderCondition = (roles: readonly Role[]): Set<string> =>
  new Set(
    roles
      .filter((role) => role.admin !== true)
      .flatMap((role) => role.grants.filter((grant) => grant.condition !== undefined))
      .map((grant) => grant.contentType),
  );

/** Which tokens go past a type's conditions: where a custom one is refused, only the others. */
export const unconditionedTokenGap = (
  contentType: string,
  { custom }: { custom: "refused" | "unheld" },
): CapabilityGap =>
  tokenGap(
    custom === "refused"
      ? `a full-access or read-only API token is held to no condition on "${contentType}": it reads every entry, and a full-access one writes them`
      : `no API token is held to a condition on "${contentType}": a custom one reads and writes every entry its scopes reach, as a read-only one reads them all and a full-access one writes them`,
    contentType,
  );

/** The fields the server fills from the session user, which a token has none of. */
export const assignedTokenGap = (contentType: string, fields: readonly string[]): CapabilityGap =>
  tokenGap(
    `${quoted(fields)} of "${contentType}" ${fields.length > 1 ? "are" : "is"} assigned from the session user, and an API token has none: what a token sends there is ignored, and an entry it creates names no one`,
    contentType,
  );
