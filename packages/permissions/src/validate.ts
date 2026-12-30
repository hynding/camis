import { fail, ok, type IrDocument, type IrError, type Result } from "@camis/ir-schema";
import { freeVars, type Expression } from "@camis/expr";
import type { ContentType } from "@camis/ir-schema";
import { PUBLIC_ROLE, type Role } from "./model";
import { relationHops } from "./record-filter";
import { MAX_RELATION_HOPS, relationPathVariables } from "./relation-paths";

/**
 * The located errors of a condition's relation paths: one crossing more relations than
 * MAX_RELATION_HOPS, or one whose first step is no owning relation of `ct` or whose last names no
 * record variable of its target.
 */
const relationPathErrors = (
  condition: Expression,
  ct: ContentType,
  types: readonly ContentType[],
  rule: string,
  path: (string | number)[],
): IrError[] => {
  const paths = relationPathVariables(ct, types);
  return freeVars(condition).flatMap((name): IrError[] => {
    const hops = relationHops(name);
    if (hops === 0) return [];
    const location = { contentType: ct.name, rule };
    if (hops > MAX_RELATION_HOPS)
      return [
        {
          code: "relation_path_too_deep",
          message: `condition on "${ct.name}" reads ${name}, ${hops} relations deep; a condition may follow one owning relation (record.<relation>.<field>)`,
          location,
          path,
        },
      ];
    if (paths.has(name)) return [];
    return [
      {
        code: "unknown_relation_path",
        message: `condition on "${ct.name}" reads ${name}, which names no record variable of an entry a manyToOne/oneToOne relation of "${ct.name}" holds`,
        location,
        path,
      },
    ];
  });
};

export interface IrBundle {
  document: IrDocument;
  roles: Role[];
  /** Role assigned to newly registered users (Strapi API style). */
  defaultRole?: string;
}

/** Cross-check that every grant/field-rule references an existing content type and field. */
export const validateBundle = (bundle: IrBundle): Result<IrBundle> => {
  const byName = new Map(bundle.document.contentTypes.map((ct) => [ct.name, ct]));
  const errors: IrError[] = [];
  bundle.roles.forEach((role, ri) => {
    if (role.name === PUBLIC_ROLE && role.admin === true) {
      errors.push({
        code: "public_admin_role",
        message: `the "${PUBLIC_ROLE}" role cannot be an admin role: a guest has no account to sign in with`,
        location: { rule: role.name },
        path: ["roles", ri, "admin"],
      });
    }
    role.grants.forEach((grant, gi) => {
      const ct = byName.get(grant.contentType);
      if (!ct) {
        errors.push({
          code: "unknown_grant_content_type",
          message: `grant references unknown content type "${grant.contentType}"`,
          location: { contentType: grant.contentType, rule: role.name },
          path: ["roles", ri, "grants", gi, "contentType"],
        });
        return;
      }
      const fields = new Set(ct.fields.map((f) => f.name));
      const types = bundle.document.contentTypes;
      if (grant.condition !== undefined)
        errors.push(
          ...relationPathErrors(grant.condition, ct, types, role.name, [
            "roles",
            ri,
            "grants",
            gi,
            "condition",
          ]),
        );
      grant.fieldRules?.forEach((fr, fi) => {
        if (fr.when !== undefined)
          errors.push(
            ...relationPathErrors(fr.when, ct, types, role.name, [
              "roles",
              ri,
              "grants",
              gi,
              "fieldRules",
              fi,
              "when",
            ]),
          );
      });
      grant.fieldRules?.forEach((fr, fi) => {
        if (!fields.has(fr.field)) {
          errors.push({
            code: "unknown_field_rule_field",
            message: `field rule references unknown field "${grant.contentType}.${fr.field}"`,
            location: { contentType: grant.contentType, field: fr.field, rule: role.name },
            path: ["roles", ri, "grants", gi, "fieldRules", fi, "field"],
          });
        }
      });
      const userTypes = new Set(
        bundle.document.contentTypes.filter((c) => c.builtin === "user").map((c) => c.name),
      );
      Object.keys(grant.assign ?? {}).forEach((name) => {
        const f = ct.fields.find((x) => x.name === name);
        if (!f) {
          errors.push({
            code: "unknown_assign_field",
            message: `assign references unknown field "${grant.contentType}.${name}"`,
            location: { contentType: grant.contentType, field: name, rule: role.name },
            path: ["roles", ri, "grants", gi, "assign", name],
          });
          return;
        }
        const owning =
          f.type === "relation" &&
          (f.relationKind === "manyToOne" || f.relationKind === "oneToOne") &&
          userTypes.has(f.target);
        if (!owning) {
          errors.push({
            code: "assign_not_user_relation",
            message: `assign target "${grant.contentType}.${name}" must be a manyToOne/oneToOne relation to the builtin user type`,
            location: { contentType: grant.contentType, field: name, rule: role.name },
            path: ["roles", ri, "grants", gi, "assign", name],
          });
        }
      });
    });
  });
  const endpoints = new Set((bundle.document.endpoints ?? []).map((e) => e.name));
  bundle.roles.forEach((role, ri) =>
    role.endpoints?.forEach((name, ei) => {
      if (endpoints.has(name)) return;
      errors.push({
        code: "unknown_role_endpoint",
        message: `role "${role.name}" lists endpoint "${name}", which the document does not declare`,
        location: { rule: role.name },
        path: ["roles", ri, "endpoints", ei],
      });
    }),
  );
  const signUpRoles = bundle.document.accounts?.signUp?.roles;
  if (signUpRoles !== undefined && bundle.defaultRole === undefined) {
    errors.push({
      code: "sign_up_roles_without_default_role",
      message:
        "accounts.signUp may give roles, but no defaultRole is declared for the sign-ups it gives none",
      location: {},
      path: ["document", "accounts", "signUp", "roles"],
    });
  }
  (signUpRoles ?? []).forEach((name, i) => {
    const path = ["document", "accounts", "signUp", "roles", i];
    const role = bundle.roles.find((r) => r.name === name);
    if (role === undefined) {
      errors.push({
        code: "unknown_sign_up_role",
        message: `accounts.signUp may give role "${name}", which is not declared`,
        location: { rule: name },
        path,
      });
    } else if (role.name === PUBLIC_ROLE || role.admin === true) {
      errors.push({
        code: "sign_up_role_not_given",
        message: `accounts.signUp may give role "${name}", which no sign-up may take: it is the public role or an admin's`,
        location: { rule: name },
        path,
      });
    }
  });
  if (
    bundle.defaultRole !== undefined &&
    !bundle.roles.some((r) => r.name === bundle.defaultRole)
  ) {
    errors.push({
      code: "unknown_default_role",
      message: `defaultRole "${bundle.defaultRole}" does not name a declared role`,
      location: { rule: bundle.defaultRole },
      path: ["defaultRole"],
    });
  }
  return errors.length > 0 ? fail(errors) : ok(bundle);
};
