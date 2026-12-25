import {
  inverseApiName,
  type CapabilityGap,
  type ContentType,
  type Field,
  type FieldType,
  type IrDocument,
} from "@camis/ir-schema";

/** The rules a field may state that a target's own users may not apply. */
const RULES = [
  "required",
  "unique",
  "private",
  "minLength",
  "maxLength",
  "min",
  "max",
  "pattern",
  "validate",
  "trim",
  "writable",
  "default",
] as const;
type Rule = (typeof RULES)[number];

/** A field of the users a target brings itself. */
export interface NativeUserField {
  /** The IR types it can stand for. */
  types: readonly FieldType[];
  /** The rules the target applies to it, each with the value it applies. */
  states?: Partial<Record<Rule, boolean | number>>;
}
export type NativeUserFields = Readonly<Record<string, NativeUserField>>;

const nativeOf = (field: Field, native: NativeUserFields): NativeUserField | undefined => {
  const own = Object.hasOwn(native, field.name) ? native[field.name] : undefined;
  return own?.types.includes(field.type) === true ? own : undefined;
};

const usersOf = (doc: IrDocument): ContentType[] =>
  doc.contentTypes.filter((ct) => ct.builtin === "user");

const listed = (items: readonly string[]): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const unapplied = (field: Field, { states = {} }: NativeUserField): Rule[] =>
  RULES.filter((rule) => {
    const stated = (field as Partial<Record<Rule, unknown>>)[rule];
    if (stated === undefined || stated === states[rule]) return false;
    if (rule === "default") return true;
    // The one rule whose `true` is what a target does anyway.
    if (rule === "writable") return stated !== true;
    return (
      stated !== false && !(rule === "minLength" && Number(stated) <= Number(states[rule] ?? 0))
    );
  });

const droppedGap = (
  user: ContentType,
  field: Field,
  target: string,
  native: NativeUserFields,
): CapabilityGap => {
  const held = Object.hasOwn(native, field.name) ? native[field.name] : undefined;
  const why =
    held === undefined
      ? `hold no such field (they hold ${Object.keys(native).join(", ")})`
      : `hold it as ${held.types.join(" or ")}, not ${field.type}`;
  const read =
    field.type === "relation" && field.inverse !== undefined
      ? `, and "${inverseApiName(field)}" of "${field.target}" would read it`
      : "";
  return {
    feature: "builtinUserField",
    location: { contentType: user.name, field: field.name },
    severity: read === "" ? "downgrade" : "error",
    message: `"${field.name}" is dropped: ${target} brings its own users, which ${why}${read}; state it on a content type of the project with a relation to "${user.name}"`,
  };
};

/** A field the target keeps private of its users proves an account: no hook is handed one. */
const secretGaps = (
  doc: IrDocument,
  user: ContentType,
  target: string,
  native: NativeUserFields,
): CapabilityGap[] =>
  (doc.hooks ?? [])
    .filter((hook) => hook.contentType === user.name)
    .flatMap((hook) =>
      [...new Set([...hook.input, ...hook.output].map(({ name }) => name))]
        .filter((name) => Object.hasOwn(native, name) && native[name]!.states?.private === true)
        .map((name) => ({
          feature: "accountHookSecret",
          location: { contentType: user.name, field: name },
          severity: "error" as const,
          message: `hook "${hook.name}" names "${name}", which ${target} keeps private: what proves an account is handed to no hook`,
        })),
    );

/**
 * One gap per field of the builtin user that the users a target brings itself do not hold, and one
 * per field they hold without every rule the IR states on it. A relation another type reads back
 * is an `error`: that type would be generated with an inverse of nothing. So is a hook that names
 * a field they keep private.
 */
export const builtinUserGaps = (
  doc: IrDocument,
  target: string,
  native: NativeUserFields,
): CapabilityGap[] =>
  usersOf(doc).flatMap((user) => [
    ...user.fields.flatMap((field): CapabilityGap[] => {
      const held = nativeOf(field, native);
      if (held === undefined) return [droppedGap(user, field, target, native)];
      const rules = unapplied(field, held);
      return rules.length === 0
        ? []
        : [
            {
              feature: "builtinUserRule",
              location: { contentType: user.name, field: field.name },
              severity: "downgrade",
              message: `"${field.name}" is a field of the users ${target} brings, which do not apply its ${listed(rules)}`,
            },
          ];
    }),
    ...secretGaps(doc, user, target, native),
  ]);

/** The document with only the fields of the builtin user a target's own users hold. */
export const withKeptUserFields = (doc: IrDocument, native: NativeUserFields): IrDocument => ({
  ...doc,
  contentTypes: doc.contentTypes.map((ct) =>
    ct.builtin === "user"
      ? { ...ct, fields: ct.fields.filter((field) => nativeOf(field, native) !== undefined) }
      : ct,
  ),
});
