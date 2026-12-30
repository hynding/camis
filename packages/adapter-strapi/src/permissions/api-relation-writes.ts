import {
  fieldApiName,
  inverseApiName,
  type CapabilityGap,
  type ContentType,
  type IrDocument,
  type RelationKind,
} from "@camis/ir-schema";
import { freeVars } from "@camis/expr";
import {
  ownedRelations,
  recordVariables,
  relationPathVariables,
  type Role,
} from "@camis/permissions";
import { dual, strapiNames } from "@camis/strapi-schema";
import type { ApiRelationWrite, ApiTypeRules } from "./api-enforcement";
import { codePointOrder } from "./code-point-order";

// What a write through a relation changes besides the entry written, as Strapi 5 stores links: a
// link both sides declare (`inversedBy`/`mappedBy`) shows on the entry at the other end too, so
// writing it changes that entry; a to-one side's write replaces its last link; and a link whose
// other side holds one entry at most (a bidirectional oneToOne or oneToMany) takes that entry from
// the entry that held it (Strapi's deletePreviousOneToAnyRelations). A link only one side
// declares changes nothing at the other end.

const TO_ONE: readonly RelationKind[] = ["oneToOne", "manyToOne"];
const ONE_TO_ANY: readonly RelationKind[] = ["oneToOne", "oneToMany"];

const BUILTIN_PLUGIN: Record<string, string> = { user: "users-permissions", file: "upload" };

/** A relation attribute of a type: its own field or the inverse another type's field declares. */
interface RelationAttribute {
  holder: ContentType;
  attribute: string;
  target: ContentType;
  kind: RelationKind;
  mirrored: boolean;
  /** The IR field at the other end that holds the link, when this attribute is its inverse. */
  inverseOf?: string;
}

const attributesOf = (doc: IrDocument): RelationAttribute[] => {
  const byName = new Map(doc.contentTypes.map((ct) => [ct.name, ct]));
  const out: RelationAttribute[] = [];
  for (const ct of doc.contentTypes) {
    for (const f of ct.fields) {
      if (f.type !== "relation") continue;
      const target = byName.get(f.target);
      if (target === undefined) continue;
      const inverse = inverseApiName(f);
      out.push({
        holder: ct,
        attribute: fieldApiName(f),
        target,
        kind: f.relationKind,
        mirrored: inverse !== undefined,
      });
      if (inverse !== undefined)
        out.push({
          holder: target,
          attribute: inverse,
          target: ct,
          kind: dual(f.relationKind),
          mirrored: true,
          inverseOf: f.name,
        });
    }
  }
  return out;
};

const writeOf = (a: RelationAttribute): ApiRelationWrite => ({
  target: strapiNames(a.target).uid,
  mirrored: a.mirrored,
  toOne: TO_ONE.includes(a.kind),
  exclusive: a.mirrored && ONE_TO_ANY.includes(a.kind),
});

const writes = (role: Role, type: string, outright = false): boolean =>
  role.grants.some(
    (g) =>
      g.contentType === type &&
      (g.actions.includes("create") || g.actions.includes("update")) &&
      (!outright || g.condition === undefined),
  );

const updatesOutright = (role: Role, type: string): boolean =>
  role.grants.some(
    (g) => g.contentType === type && g.actions.includes("update") && g.condition === undefined,
  );

/**
 * How a role's update of `target` decides on the link `field` holds: "none" where it holds no
 * update of it, "reads" where a condition of its update reads that relation (its id, or a path
 * through it), so a move would change the verdict only a check after the write could see.
 */
const updateOfMoved = (
  doc: IrDocument,
  role: Role,
  target: ContentType,
  field: string,
): "none" | "reads" | undefined => {
  const updates = role.grants.filter(
    (g) => g.contentType === target.name && g.actions.includes("update"),
  );
  if (updates.length === 0) return "none";
  const variables = recordVariables(target);
  const paths = relationPathVariables(target, doc.contentTypes);
  const reads = updates.some((g) =>
    (g.condition === undefined ? [] : freeVars(g.condition)).some(
      (name) => variables.get(name)?.field === field || paths.get(name)?.relation === field,
    ),
  );
  return reads ? "reads" : undefined;
};

/** An inverse a non-admin role writes, refused to it, and why. */
interface InverseRefusal {
  attribute: RelationAttribute;
  role: Role;
  why: "none" | "reads";
}

/**
 * The inverses each non-admin role may not write. A link written from the side that holds no key
 * is an update of each entry it links or unlinks, which the controllers can check only before the
 * write: a role that does not update the other type may not write it, nor one whose update there
 * reads the relation, since the entry as moved (to another holder, or to none) is never checked.
 */
const inverseRefusals = (doc: IrDocument, roles: readonly Role[]): InverseRefusal[] =>
  attributesOf(doc).flatMap((attribute) => {
    const field = attribute.inverseOf;
    if (field === undefined) return [];
    if (attribute.holder.builtin !== undefined || attribute.target.builtin !== undefined) return [];
    return roles
      .filter((role) => role.admin !== true && writes(role, attribute.holder.name))
      .flatMap((role) => {
        const why = updateOfMoved(doc, role, attribute.target, field);
        return why === undefined ? [] : [{ attribute, role, why }];
      });
  });

/**
 * Per content type, the relation attributes whose writes change an entry the generated
 * controllers guard: one a type with rules shows (a mirrored link into it), one taken from a
 * last holder that has rules itself (an exclusive link of a type with rules), or an inverse some
 * role may not write.
 */
export const projectRelationWrites = (
  doc: IrDocument,
  own: ReadonlySet<string>,
  roles: readonly Role[],
): Map<string, Record<string, ApiRelationWrite>> => {
  const refused = inverseRefusals(doc, roles);
  const out = new Map<string, Record<string, ApiRelationWrite>>();
  const sorted = [...attributesOf(doc)].sort((a, b) => codePointOrder(a.attribute, b.attribute));
  for (const a of sorted) {
    if (a.holder.builtin !== undefined || a.target.builtin !== undefined) continue;
    const refusedTo = refused
      .filter((r) => r.attribute.holder === a.holder && r.attribute.attribute === a.attribute)
      .map((r) => r.role.name)
      .sort(codePointOrder);
    const write = { ...writeOf(a), ...(refusedTo.length > 0 ? { refusedTo } : {}) };
    const guarded =
      (own.has(a.target.name) && write.mirrored) ||
      (own.has(a.holder.name) && write.exclusive) ||
      refusedTo.length > 0;
    if (!guarded) continue;
    out.set(a.holder.name, { ...(out.get(a.holder.name) ?? {}), [a.attribute]: write });
  }
  return out;
};

/**
 * Each inverse refused to a role on the content API (a downgrade: Strapi itself would let it), or
 * one Strapi serves unchecked there (a single type's controller; an error). And each inverse the
 * admin-panel copy of a role writes where it does not update the other type outright: Strapi's
 * content manager links from the inverse without checking the moved entries (an error). There an
 * admin role's conditions hold, while a non-admin role's deny every entry (they read `record.*`,
 * which its admin-panel copy cannot), so only its writes no condition narrows reach the inverse.
 */
export const inverseWriteGaps = (doc: IrDocument, roles: readonly Role[]): CapabilityGap[] => {
  const api = inverseRefusals(doc, roles).map(({ attribute: a, role, why }): CapabilityGap => {
    const moved = `role "${role.name}" writes "${a.holder.name}", whose inverse "${a.attribute}" moves entries of "${a.target.name}"`;
    const single = a.holder.kind === "single";
    const reason =
      why === "none"
        ? "which it does not update"
        : `which it updates only under a condition reading "${a.inverseOf}"`;
    return {
      feature: "apiInverseRelationWrite",
      location: { contentType: a.holder.name, field: a.attribute, rule: role.name },
      severity: single ? "error" : "downgrade",
      message: single
        ? `${moved}, ${reason}; Strapi's own single-type controller serves that write unchecked`
        : why === "none"
          ? `${moved}, ${reason}: the role may not write "${a.attribute}" (refused with 403); Strapi itself would let it`
          : `${moved}, ${reason}: the Strapi content API checks an entry before the write, so the role may not write "${a.attribute}" (refused with 403); Strapi itself would let it`,
    };
  });
  const admin = attributesOf(doc).flatMap((a): CapabilityGap[] => {
    if (a.inverseOf === undefined) return [];
    if (a.holder.builtin !== undefined || a.target.builtin !== undefined) return [];
    return roles
      .filter(
        (role) =>
          writes(role, a.holder.name, role.admin !== true) && !updatesOutright(role, a.target.name),
      )
      .map((role) => ({
        feature: "adminInverseRelationWrite",
        location: { contentType: a.holder.name, field: a.attribute, rule: role.name },
        severity: "error",
        message: `the admin-panel copy of role "${role.name}" writes "${a.holder.name}", whose inverse "${a.attribute}" moves entries of "${a.target.name}", which it does not update outright; Strapi's content manager links from the inverse without checking the moved entries, and camis cannot change it`,
      }));
  });
  return [...api, ...admin];
};

/**
 * A role that writes a built-in or single type whose mirrored relation changes entries of a type
 * with rules, where the role does not update those outright: the plugin's or Strapi's own
 * controller serves that write, and checks nothing of camis's.
 */
export const relationWriteGaps = (
  doc: IrDocument,
  roles: readonly Role[],
  types: readonly ApiTypeRules[],
): CapabilityGap[] => {
  const gaps: CapabilityGap[] = [];
  const rulesOf = new Map(types.filter((t) => t.own).map((t) => [t.contentType, t]));
  const owned = ownedRelations(doc, [...roles]);
  for (const role of roles.filter((r) => r.admin !== true)) {
    for (const a of attributesOf(doc)) {
      const target = rulesOf.get(a.target.name);
      if (!a.mirrored || target === undefined) continue;
      if (a.holder.builtin === undefined && a.holder.kind !== "single") continue;
      // The user API is sent no inverse of an assigned relation (runtime/owner-inverses.ts).
      if (a.inverseOf !== undefined && owned.get(a.target.name)?.includes(a.inverseOf)) continue;
      const writes = role.grants.some(
        (g) =>
          g.contentType === a.holder.name &&
          (g.actions.includes("create") || g.actions.includes("update")),
      );
      if (!writes || target.roles[role.name]?.update === true) continue;
      const served =
        a.holder.builtin !== undefined
          ? `the ${BUILTIN_PLUGIN[a.holder.builtin] ?? a.holder.builtin} plugin serves that write unchecked`
          : "Strapi's own single-type controller serves that write unchecked";
      const which =
        a.holder.builtin === undefined ? `single type "${a.holder.name}"` : `"${a.holder.name}"`;
      gaps.push({
        feature: "apiRelationReach",
        location: { contentType: a.holder.name, rule: role.name },
        severity: "error",
        message: `role "${role.name}" writes ${which}, whose relation ${a.holder.name}.${a.attribute} changes entries of "${a.target.name}", which it does not update outright; ${served}`,
      });
    }
  }
  return gaps;
};
