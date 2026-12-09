import type { IrDocument } from "@camis/ir-schema";
import type { Role } from "./model";

/**
 * The rows a user owns: per content type, the fields some grant (of any role) assigns from
 * `user.id`, sorted, the types in IR order. `assign` is the IR's one statement that a relation
 * names the account that made a row, and the validator holds it to a to-one relation to the
 * built-in user, so a row is its user's when any of these fields holds the user. A relation to the
 * user that no grant assigns says nothing about who owns the row.
 */
export const ownedRelations = (doc: IrDocument, roles: Role[]): Map<string, string[]> => {
  const assigned = new Map<string, Set<string>>();
  for (const role of roles)
    for (const grant of role.grants) {
      const fields = Object.keys(grant.assign ?? {});
      if (fields.length === 0) continue;
      const set = assigned.get(grant.contentType) ?? new Set<string>();
      fields.forEach((field) => set.add(field));
      assigned.set(grant.contentType, set);
    }
  return new Map(
    doc.contentTypes
      .filter((ct) => assigned.has(ct.name))
      .map((ct) => [ct.name, [...assigned.get(ct.name)!].sort()]),
  );
};
