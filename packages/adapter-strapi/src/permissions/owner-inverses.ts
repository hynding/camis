import { inverseApiName, type IrDocument } from "@camis/ir-schema";
import { ownedRelations, type Role } from "@camis/permissions";

/**
 * The user's attributes that are the other side of a relation some grant assigns, by name. An
 * assigned relation is a to-one one to the built-in user, so no other type or component has one.
 */
export const userInversesOfAssigned = (doc: IrDocument, roles: Role[]): string[] => {
  const owned = ownedRelations(doc, roles);
  return [
    ...new Set(
      doc.contentTypes.flatMap((ct) =>
        ct.fields.flatMap((f) => {
          const inverse = f.type === "relation" ? inverseApiName(f) : undefined;
          return inverse !== undefined && owned.get(ct.name)?.includes(f.name) === true
            ? [inverse]
            : [];
        }),
      ),
    ),
  ].sort();
};
