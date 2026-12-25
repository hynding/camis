import { decimalDigits } from "@camis/ir-core";
import { STRING_LENGTH, isStringLike, stringColumn } from "@camis/adapter-kernel";
import { fieldApiName, inverseApiName, type Field } from "@camis/ir-schema";
import { toStrapiMediaKinds } from "./media-kinds";
import { kebab } from "./names";
import { strapiPattern } from "./patterns";

type Attribute = Record<string, unknown>;

const TYPE_MAP: Record<string, string> = {
  richText: "richtext",
  bigInteger: "biginteger",
  dateTime: "datetime",
  dynamicZone: "dynamiczone",
  polymorphicRelation: "relation",
  polymorphicInverse: "relation",
};

// Copy a key onto the attribute only when defined (no `undefined` keys → stable JSON).
const put = (attr: Attribute, key: string, value: unknown): void => {
  if (value !== undefined) attr[key] = value;
};

const PLUGIN_USER_UID = "plugin::users-permissions.user";

/**
 * Strapi's database layer makes a string a varchar(255) whatever its bound; a longer bound gets
 * column settings for the column `stringColumn` chooses, which Strapi lays over it.
 */
const stringColumnSettings = (field: Field): Attribute | undefined => {
  if (!isStringLike(field) || field.maxLength === undefined || field.maxLength <= STRING_LENGTH)
    return undefined;
  const column = stringColumn(field);
  // A longtext whatever the tier: Strapi's MySQL schema inspector reads back only a longtext as a
  // text column, so a text or mediumtext one would differ from its settings and be altered again
  // on every start.
  return column.kind === "string"
    ? { type: "string", args: [column.length] }
    : { type: "text", args: ["longtext"] };
};
/** The custom field Strapi's color-picker plugin registers; it stores a string. */
export const COLOR_PICKER_UID = "plugin::color-picker.color";

/** The Strapi type a field holds once a running Strapi has converted its custom field. */
export const storedType = (field: Field): string =>
  field.type === "color" ? "string" : (TYPE_MAP[field.type] ?? field.type);

export const toAttribute = (
  field: Field,
  builtinUsers: ReadonlySet<string> = new Set(),
  componentUids: ReadonlyMap<string, string> = new Map(),
): Attribute => {
  const f = field as Field & Record<string, unknown>;
  const attr: Attribute = { type: TYPE_MAP[field.type] ?? field.type };
  const withPrivate = (a: Attribute): Attribute => {
    put(a, "private", field.private);
    // Strapi refuses a non-writable attribute in a content API body and sets it itself.
    if (field.writable === false) a.writable = false;
    return a;
  };

  if (field.type === "enumeration") {
    attr.enum = field.values;
    put(attr, "default", field.default);
    put(attr, "required", f.required);
    return withPrivate(attr);
  }

  if (field.type === "relation") {
    const targetSingular = kebab(field.target);
    attr.relation = field.relationKind;
    attr.target = builtinUsers.has(field.target)
      ? PLUGIN_USER_UID
      : `api::${targetSingular}.${targetSingular}`;
    put(attr, "inversedBy", inverseApiName(field));
    put(attr, "required", f.required);
    return withPrivate(attr);
  }

  if (field.type === "polymorphicRelation") {
    attr.relation = field.many ? "morphToMany" : "morphToOne";
    return withPrivate(attr);
  }

  if (field.type === "polymorphicInverse") {
    const targetSingular = kebab(field.target);
    attr.relation = field.many ? "morphMany" : "morphOne";
    attr.target = `api::${targetSingular}.${targetSingular}`;
    attr.morphBy = field.viaNames?.api ?? field.via;
    return withPrivate(attr);
  }

  if (field.type === "dynamicZone") {
    attr.components = field.components.map((c) => componentUids.get(c) ?? `shared.${kebab(c)}`);
    return withPrivate(attr);
  }

  if (field.type === "component") {
    attr.component = componentUids.get(field.component) ?? `shared.${kebab(field.component)}`;
    attr.repeatable = field.repeatable;
    return withPrivate(attr);
  }

  if (field.type === "color") {
    attr.type = "customField";
    attr.customField = COLOR_PICKER_UID;
  }
  if (field.editor !== undefined) {
    attr.type = "customField";
    attr.customField = field.editor.name;
    put(attr, "options", field.editor.options);
  }
  put(attr, "required", f.required);
  put(attr, "unique", f.unique);
  put(attr, "minLength", f.minLength);
  put(attr, "maxLength", f.maxLength);
  put(attr, "min", f.min);
  put(attr, "max", f.max);
  put(attr, "default", f.default);
  put(attr, "targetField", f.targetField);
  put(attr, "multiple", f.multiple);
  if (typeof f.pattern === "string") attr.regex = strapiPattern(f.pattern);
  // Strapi's database layer lays an attribute's `column` over the column its type makes, which
  // for a decimal is decimal(10, 2).
  const digits = decimalDigits(field);
  if (digits !== undefined)
    attr.column = { type: "decimal", args: [digits.precision, digits.scale] };
  put(attr, "column", stringColumnSettings(field));
  if (field.type === "media" && field.allowedTypes !== undefined) {
    attr.allowedTypes = toStrapiMediaKinds(field.allowedTypes);
  }
  return withPrivate(attr);
};

export const toAttributes = (
  fields: Field[],
  builtinUsers: ReadonlySet<string> = new Set(),
  componentUids: ReadonlyMap<string, string> = new Map(),
): Record<string, Attribute> => {
  const out: Record<string, Attribute> = {};
  for (const field of fields)
    out[fieldApiName(field)] = toAttribute(field, builtinUsers, componentUids);
  return out;
};
