import { z } from "zod";
import { shapeField } from "./hooks";
import { typeName } from "./identifiers";

/** What a sign-up has whatever the project asks: no screen reads a field of these names. */
export const SIGN_UP_OWN_FIELDS: readonly string[] = ["username", "email", "password"];

/**
 * A sign-up's screen: hand-written code that sees each sign-up, by password or a provider's first
 * sign-in, before any account is made. It reads the fields the visitor sends beside the sign-up's
 * own, which no account keeps, and refuses the sign-up or gives the new account one of `roles`.
 */
export const signUp = z
  .object({
    hook: typeName,
    fields: z.array(shapeField).max(16).optional(),
    /** The roles the screen may give; absent, every new account takes the default role. */
    roles: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();
export type SignUp = z.infer<typeof signUp>;

interface Names {
  contentTypes: readonly { builtin?: string | undefined }[];
  hooks?: readonly { name: string }[] | undefined;
  policies?: readonly { name: string }[] | undefined;
  middlewares?: readonly { name: string }[] | undefined;
  schedules?: readonly { name: string }[] | undefined;
  endpoints?: readonly { name: string; middlewares?: readonly string[] | undefined }[] | undefined;
}

export const refineSignUp = (doc: Names, screen: SignUp, ctx: z.RefinementCtx): void => {
  const refuse = (irCode: string, message: string, path: (string | number)[]): void =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, params: { irCode }, path });
  const at = (...path: (string | number)[]) => ["accounts", "signUp", ...path];
  if (!doc.contentTypes.some((ct) => ct.builtin === "user"))
    refuse(
      "sign_up_without_user",
      "accounts.signUp screens sign-ups of the built-in User, which the document does not have",
      at(),
    );
  (screen.fields ?? []).forEach(({ name }, i, fields) => {
    if (SIGN_UP_OWN_FIELDS.includes(name))
      refuse(
        "sign_up_field_reserved",
        `accounts.signUp reads "${name}", which every sign-up already has`,
        at("fields", i, "name"),
      );
    if (fields.findIndex((f) => f.name === name) !== i)
      refuse(
        "duplicate_sign_up_field",
        `accounts.signUp reads "${name}" twice`,
        at("fields", i, "name"),
      );
  });
  (screen.roles ?? []).forEach((role, i, roles) => {
    if (roles.indexOf(role) !== i)
      refuse(
        "duplicate_sign_up_role",
        `accounts.signUp names role "${role}" twice`,
        at("roles", i),
      );
  });
  const taken = [doc.hooks, doc.policies, doc.middlewares, doc.schedules, doc.endpoints]
    .flatMap((list) => (list ?? []).map((h) => h.name))
    .concat((doc.endpoints ?? []).flatMap((e) => e.middlewares ?? []));
  if (taken.includes(screen.hook))
    refuse(
      "sign_up_hook_name_taken",
      `accounts.signUp's hook "${screen.hook}" has the name of another hook, policy, middleware, schedule or endpoint`,
      at("hook"),
    );
};
