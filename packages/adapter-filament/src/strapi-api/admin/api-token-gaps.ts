import type { CapabilityGap, IrDocument } from "@camis/ir-schema";
import {
  assignedTokenGap,
  ownedRelations,
  typesUnderCondition,
  unconditionedTokenGap,
  type Role,
} from "@camis/permissions";

/**
 * StrapiApiTokens answers every grant a token's scopes reach with no user, so its queries skip the
 * roles' row conditions: a custom token's too, which the Strapi target refuses there instead.
 */
export const apiTokenGaps = (doc: IrDocument, roles: Role[]): CapabilityGap[] => {
  const conditioned = typesUnderCondition(roles);
  const owned = ownedRelations(doc, roles);
  return doc.contentTypes.flatMap(({ name }) => [
    ...(conditioned.has(name) ? [unconditionedTokenGap(name, { custom: "unheld" })] : []),
    ...(owned.has(name) ? [assignedTokenGap(name, owned.get(name)!)] : []),
  ]);
};
