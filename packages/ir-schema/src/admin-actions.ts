import { z } from "zod";
import { expression, freeVars } from "@camis/expr";
import { field } from "./fields";
import { fieldName, typeName } from "./identifiers";

/**
 * The grant on the record an action needs, beside its own condition: one of a role's actions
 * (`@camis/permissions` ACTIONS, which this package cannot import).
 */
export const ACTION_GRANTS = ["create", "read", "update", "delete", "publish"] as const;

/** What an admin action asks for in its form: a plain value, never a relation or a file. */
export const ACTION_INPUT_TYPES = new Set([
  "string",
  "text",
  "email",
  "integer",
  "boolean",
  "enumeration",
  "date",
  "dateTime",
]);

export const ACTION_COLORS = ["primary", "danger", "warning", "success", "gray"] as const;

/**
 * A button the admin offers on an entry (and, with `bulk`, on the selected ones): Unpublish,
 * Approve, Deactivate. Its handler is hand-written Ring 2 code; the target refuses it on the server
 * unless the user holds `requires` on the entry and `allowWhen` (Ring 1 over `record.*`, with
 * `record.id`, and `user.*`) holds, and offers it only then.
 */
export const adminAction = z
  .object({
    name: fieldName,
    label: z.string().min(1).optional(),
    handler: typeName,
    bulk: z.boolean().optional(),
    requires: z.enum(ACTION_GRANTS).optional(),
    /** A confirmation step showing this text before the action runs. */
    confirm: z.string().min(1).optional(),
    /** A confirmation step the user passes by typing the entry's value of this field. */
    confirmWith: fieldName.optional(),
    allowWhen: expression.optional(),
    input: z.array(field).min(1).optional(),
    color: z.enum(ACTION_COLORS).optional(),
  })
  .strict();
export type AdminAction = z.infer<typeof adminAction>;

const issue = (ctx: z.RefinementCtx, irCode: string, message: string, path: (string | number)[]) =>
  ctx.addIssue({ code: z.ZodIssueCode.custom, message, params: { irCode }, path });

/** A type's actions: one per name, each handler its own, their fields and variables its own. */
export const refineActions = (
  typeName: string,
  fieldNames: ReadonlySet<string>,
  actions: readonly AdminAction[],
  ctx: z.RefinementCtx,
  handlers: Set<string>,
): void => {
  const names = new Set<string>();
  actions.forEach((a, i) => {
    if (names.has(a.name))
      issue(
        ctx,
        "duplicate_action",
        `content type "${typeName}" has two actions named "${a.name}"`,
        ["actions", i, "name"],
      );
    names.add(a.name);
    if (handlers.has(a.handler))
      issue(
        ctx,
        "duplicate_action_handler",
        `action "${a.name}" names handler "${a.handler}", which another action also names`,
        ["actions", i, "handler"],
      );
    handlers.add(a.handler);
    if (a.confirmWith !== undefined && !fieldNames.has(a.confirmWith))
      issue(
        ctx,
        "unknown_action_confirm_field",
        `action "${a.name}" asks the user to type the "${a.confirmWith}" of "${typeName}", which has no such field`,
        ["actions", i, "confirmWith"],
      );
    if (a.allowWhen !== undefined)
      for (const v of freeVars(a.allowWhen))
        if (!v.startsWith("record.") && !v.startsWith("user."))
          issue(
            ctx,
            "action_condition_variable",
            `action "${a.name}"'s condition reads "${v}"; it may read only record.* and user.*`,
            ["actions", i, "allowWhen"],
          );
    (a.input ?? []).forEach((f, j) => {
      if (!ACTION_INPUT_TYPES.has(f.type))
        issue(
          ctx,
          "action_input_type",
          `action "${a.name}" asks for a ${f.type}; an action's input is a plain value`,
          ["actions", i, "input", j, "type"],
        );
    });
  });
};
