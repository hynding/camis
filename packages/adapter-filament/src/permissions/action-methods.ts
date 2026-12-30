import type { Expression } from "@camis/expr";
import type { ContentType } from "@camis/ir-schema";
import { actionAbility } from "../admin-actions";
import { permissionKey, POLICY_METHODS } from "./keys";
import type { PolicyMethodSpec, PolicySpec } from "./project";

const both = (a: Expression, b: Expression | undefined): Expression =>
  b === undefined ? a : { kind: "and", args: [a, b] };

/**
 * A policy method per admin action: the grant it needs on the entry (the method that grant's
 * record check is, roles and conditions alike), with its own condition on top for every role.
 */
export const actionPolicyMethods = (spec: PolicySpec, ct: ContentType): PolicyMethodSpec[] =>
  (ct.actions ?? []).map((a) => {
    const grant = a.requires ?? "update";
    const base = POLICY_METHODS[grant].find((m) => m.record)!;
    const held = spec.methods.find((m) => m.method === base.method);
    const roles = held?.roles ?? [];
    const groups = held?.conditions ?? [];
    const conditioned = new Set(groups.flatMap((g) => g.roles));
    const outright = roles.filter((r) => !conditioned.has(r));
    const conditions = [
      ...groups.map((g) => ({
        roles: g.roles,
        condition: both(g.condition, a.allowWhen),
      })),
      ...(a.allowWhen !== undefined && outright.length > 0
        ? [{ roles: outright, condition: a.allowWhen }]
        : []),
    ];
    return {
      method: actionAbility(a),
      key: held?.key ?? permissionKey(ct.name, grant),
      record: true,
      roles,
      ...(conditions.length > 0 ? { conditions } : {}),
    };
  });
