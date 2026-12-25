import {
  STRING_LENGTH,
  enforcedLength,
  isStringLike,
  uniqueTextColumn,
  type StorageLayout,
  type StringBound,
} from "@camis/adapter-kernel";
import { decimalDigits } from "@camis/ir-core";
import {
  fieldApiName,
  isTrimmed,
  type CapabilityGap,
  type Component,
  type ContentType,
  type Field,
  type IrDocument,
} from "@camis/ir-schema";
import { strapiPattern } from "@camis/strapi-schema";
import { pcrePattern } from "../../patterns";
import { phpSingleQuoted } from "../../php-literal";
import { componentUid } from "./names";
import type { WireChild, WireScalar, WireShape } from "./wire-shape";

export const VALIDATOR_PATH = "app/Support/StrapiValidator.php";

/** Strapi's names for the IR's types where they differ. */
const STRAPI_TYPE: Record<string, string> = {
  richText: "richtext",
  bigInteger: "biginteger",
  dateTime: "datetime",
  dynamicZone: "dynamiczone",
  // The color-picker plugin's custom field is a string to a running Strapi.
  color: "string",
};

/** Strapi checks a uid's uniqueness whether or not its attribute says unique. */
const isUnique = (field: Field): boolean =>
  field.type === "uid" || ("unique" in field && field.unique === true);

const derived = (field: Field): boolean => "computed" in field && field.computed !== undefined;

/** A to-one link: one target replaces another, so a disconnect alone empties it. */
const toOne = (field: Field): boolean =>
  field.type === "relation"
    ? field.relationKind === "manyToOne" || field.relationKind === "oneToOne"
    : field.type === "media" && field.multiple !== true;

type Rule = Record<string, unknown>;

/** Where a unique field's value is stored: a column of the entry's row, or of rows it holds. */
interface UniqueTarget {
  /** The relations from the entry to the rows holding it, dotted (`slots.seats`), when not its own. */
  relation?: string;
  column: string;
}

/** Finds where a field of the current level is stored, by its API key; undefined when unknown. */
type Locate = (key: string) => UniqueTarget | undefined;

interface RuleContext {
  doc: IrDocument;
  /** The written shape on the laravel layout, where relations and files are written as links. */
  shape: WireShape;
  layout: StorageLayout;
  gaps: CapabilityGap[];
  contentType: string;
  /** Set once a field's uniqueness is checked against the stored rows. */
  unique: boolean;
  /** The entry's own fields a grant assigns from the session, which the client never writes. */
  assigned: ReadonlySet<string>;
  /** Set once that field is a decimal stating its digits, compared as it is stored. */
  uniqueDigits: boolean;
  /** Set once a pattern is written apart for PHP. */
  pcre: boolean;
  /** Set once a text is trimmed before it is checked. */
  trim: boolean;
}

const sameKey = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((k, i) => k === b[i]);

const startsWith = (key: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= key.length && prefix.every((k, i) => k === key[i]);

/** Rows that hold scalars and repeatables: the entry's, an item's or a zone member's. */
interface Holder {
  scalars: readonly WireScalar[];
  children: readonly WireChild[];
}

/**
 * Where a key path is stored below a holder: an embedded component's column is the holder's, a
 * repeatable's items are rows of their own, reached through its relation, at any depth.
 */
const storedAt = (
  holder: Holder,
  key: readonly string[],
  relations: string[] = [],
): UniqueTarget | undefined => {
  const column = holder.scalars.find((s) => sameKey(s.key, key))?.column;
  if (column !== undefined)
    return relations.length === 0 ? { column } : { relation: relations.join("."), column };
  const child = holder.children.find((c) => c.key.length < key.length && startsWith(key, c.key));
  return child === undefined
    ? undefined
    : storedAt(child, key.slice(child.key.length), [...relations, child.relation]);
};

const nowhere: Locate = () => undefined;

/** A field at a component path from the entry, wherever its rows are. */
const pathAt =
  (ctx: RuleContext, path: string[]): Locate =>
  (key) =>
    storedAt(ctx.shape, [...path, key]);

/** A dynamic zone member's own field: a column of its items' rows (Strapi checks no deeper). */
const memberAt =
  (ctx: RuleContext, zone: string, uid: string): Locate =>
  (key) => {
    const member = ctx.shape.zones.find((z) => z.key === zone)?.members.find((m) => m.uid === uid);
    const column = member?.scalars.find((s) => sameKey(s.key, [key]))?.column;
    return member === undefined || column === undefined
      ? undefined
      : { relation: member.relation, column };
  };

/**
 * The length a string is checked at: the length its column holds where that is less than its bound,
 * so a value the column cannot hold is refused as invalid rather than failing in the database. On
 * the laravel layout the migration capped the column (`stringColumn`); on the strapi layout it is
 * Strapi's varchar(255), unless the Strapi project gave it column settings no migration can know.
 */
export const checkedLength = (
  field: { type: string } & StringBound,
  layout: StorageLayout,
): number | undefined => {
  const indexed = layout === "laravel" ? uniqueTextColumn(field as Field) : undefined;
  if (indexed !== undefined) return Math.min(field.maxLength ?? indexed.length, indexed.length);
  if (!isStringLike(field) || field.maxLength === undefined) return undefined;
  return layout === "laravel" ? enforcedLength(field) : Math.min(field.maxLength, STRING_LENGTH);
};

const constraints = (field: Field, locate: Locate, ctx: RuleContext, path: string[]): Rule => {
  const f = field as Field & Record<string, unknown>;
  const rule: Rule = { type: STRAPI_TYPE[field.type] ?? field.type };
  // Strapi refuses it in a body, whatever it holds, and requires nothing of it: the server writes it.
  if (field.writable === false) return { ...rule, writable: false };

  for (const key of [
    "required",
    "minLength",
    "maxLength",
    "min",
    "max",
    "default",
    "maxBytes",
  ] as const)
    if (f[key] !== undefined) rule[key] = f[key];
  if (isTrimmed(field)) {
    rule.trim = true;
    ctx.trim = true;
  }
  const checked = checkedLength(field, ctx.layout);
  if (checked !== undefined) rule.maxLength = checked;
  if (typeof f.pattern === "string") {
    rule.regex = strapiPattern(f.pattern);
    // PHP matches it as JavaScript does; undefined, it is an error gap (patternGaps).
    const pcre = pcrePattern(f.pattern);
    if (pcre !== undefined && pcre !== rule.regex) {
      rule.pcre = pcre;
      ctx.pcre = true;
    }
  }
  if (field.type === "enumeration") rule.enum = field.values;
  // A client gives it on a creation only; an update's body may not hold it (StrapiValidator).
  if (field.writable === "create") rule.writable = "create";
  if (isUnique(field)) {
    const target = locate(fieldApiName(field));
    if (target === undefined) ctx.gaps.push(uncheckedUnique(ctx, [...path, fieldApiName(field)]));
    else {
      // Every write on the laravel layout keeps such a decimal rounded to its scale (DecimalDigits),
      // which is what its unique index compares.
      const digits = ctx.layout === "laravel" ? decimalDigits(field) : undefined;
      rule.unique =
        digits === undefined ? target : { ...target, digits: [digits.precision, digits.scale] };
      ctx.unique = true;
      ctx.uniqueDigits ||= digits !== undefined;
    }
  }
  return rule;
};

const uncheckedUnique = (ctx: RuleContext, path: string[]): CapabilityGap => ({
  feature: "uniqueInComponent",
  location: { contentType: ctx.contentType, field: path.join(".") },
  severity: "downgrade",
  message: `"${path.join(".")}" is unique, which camis checks ${
    ctx.layout === "laravel"
      ? "in components at any depth and in a dynamic zone's components, not below them"
      : "only among a type's own fields on the Strapi storage layout"
  }; Strapi's check of it is skipped`,
});

/**
 * Strapi's api.documents.strictRelations: a required relation or file must keep one. Only
 * the laravel layout writes links; the strapi layout reports them as gaps of their own.
 */
const linkRule = (field: Field, ctx: RuleContext): Rule | undefined =>
  ctx.layout === "laravel" && field.required === true
    ? { type: field.type, required: true, toOne: toOne(field) }
    : undefined;

/** Each written field's Strapi attribute, in field order (the order Strapi reports errors in). */
const rules = (
  fields: readonly Field[],
  ctx: RuleContext,
  locate: Locate,
  path: string[],
): Record<string, Rule> => {
  const byName = new Map<string, Component>(ctx.doc.components.map((c) => [c.name, c]));
  const out: Record<string, Rule> = {};
  for (const field of fields) {
    if (derived(field)) continue;
    // The grant fills it after the check, whatever the body says: a rule would refuse its absence.
    if (path.length === 0 && ctx.assigned.has(field.name)) continue;
    const key = fieldApiName(field);
    if (field.type === "relation" || field.type === "media") {
      const rule = linkRule(field, ctx);
      if (rule !== undefined) out[key] = rule;
    } else if (field.type === "component") {
      const component = byName.get(field.component);
      // Inside a dynamic zone's member Strapi checks no deeper than the member's own fields.
      const inner =
        ctx.layout !== "laravel" || locate === nowhere ? nowhere : pathAt(ctx, [...path, key]);
      out[key] = {
        type: "component",
        repeatable: field.repeatable,
        // Strapi requires a repeatable's list whether or not it says required (StrapiValidator).
        ...(field.repeatable !== true && field.required === true ? { required: true } : {}),
        fields: rules(component?.fields ?? [], ctx, inner, [...path, key]),
      };
    } else if (field.type === "dynamicZone") {
      out[key] = {
        type: "dynamiczone",
        components: Object.fromEntries(
          field.components.flatMap((name) => {
            const component = byName.get(name);
            return component === undefined
              ? []
              : [
                  [
                    componentUid(component),
                    rules(
                      component.fields,
                      ctx,
                      ctx.layout === "laravel" && path.length === 0
                        ? memberAt(ctx, key, componentUid(component))
                        : nowhere,
                      [...path, key],
                    ),
                  ],
                ];
          }),
        ),
      };
    } else {
      out[key] = constraints(field, locate, ctx, path);
    }
  }
  return out;
};

const literal = (value: unknown, indent: string): string => {
  if (typeof value === "string") return phpSingleQuoted(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map((v) => literal(v, indent)).join(", ")}]`;
  const entries = Object.entries(value as Record<string, unknown>);
  // A unique field's place is a small map of plain values, kept on its rule's line.
  const flat = entries.every(
    ([k, v]) => typeof v !== "object" || Array.isArray(v) || k === "unique",
  );
  if (entries.length === 0) return "[]";
  if (flat)
    return `[${entries.map(([k, v]) => `${phpSingleQuoted(k)} => ${literal(v, indent)}`).join(", ")}]`;
  const inner = `${indent}    `;
  return `[\n${entries.map(([k, v]) => `${inner}${phpSingleQuoted(k)} => ${literal(v, inner)},\n`).join("")}${indent}]`;
};

export interface EntityRules {
  /** A controller's `RULES`, which StrapiValidator checks a write's data against. */
  constant: string;
  /** Whether a field is unique, so the controller hands the validator the other entries. */
  unique: boolean;
  /** Whether a unique field is a decimal stating its digits (see `emitStrapiValidator`). */
  uniqueDigits: boolean;
  /** Whether a pattern is written apart for PHP (see `emitStrapiValidator`). */
  pcre: boolean;
  /** Whether a text is trimmed before it is checked (see `emitStrapiValidator`). */
  trim: boolean;
  gaps: CapabilityGap[];
}

/** A content type's `RULES` on a storage layout, and what of Strapi's checks it cannot make. */
export const entityRules = (
  ct: ContentType,
  doc: IrDocument,
  shape: WireShape,
  layout: StorageLayout,
  assigned: readonly string[] = [],
): EntityRules => {
  const ctx: RuleContext = {
    doc,
    shape,
    layout,
    gaps: [],
    contentType: ct.name,
    unique: false,
    assigned: new Set(assigned),
    uniqueDigits: false,
    pcre: false,
    trim: false,
  };
  const built = rules(ct.fields, ctx, pathAt(ctx, []), []);
  return {
    constant: `    /** Each written field's Strapi attribute, for StrapiValidator. */\n    private const RULES = ${literal(built, "    ")};\n`,
    unique: ctx.unique,
    uniqueDigits: ctx.uniqueDigits,
    pcre: ctx.pcre,
    trim: ctx.trim,
    gaps: ctx.gaps,
  };
};
