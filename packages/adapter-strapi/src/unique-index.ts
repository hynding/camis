import type { CapabilityGap, ContentType, IrDocument } from "@camis/ir-schema";

const isUnique = (field: ContentType["fields"][number]): boolean =>
  (field as { unique?: unknown }).unique === true;

// Strapi keeps a text in a text column, on which MySQL refuses a key without a prefix length
// (ER 1170) and PostgreSQL a value past its btree entry: its uniqueness stays Strapi's validation's.
const isText = (field: ContentType["fields"][number]): boolean =>
  field.type === "text" || field.type === "richText";

const isIndexed = (field: ContentType["fields"][number]): boolean =>
  isUnique(field) && !isText(field);

/** The types whose schema camis writes: a builtin type's is its plugin's. */
const ownTypes = (doc: IrDocument): ContentType[] =>
  doc.contentTypes.filter((ct) => ct.builtin === undefined);

/** Whether one row holds each entry: no draft beside its published version, no row per locale. */
const oneRowPerEntry = (ct: ContentType): boolean =>
  ct.options?.draftPublish !== true && ct.options?.localized !== true;

/**
 * The content type's schema attributes with a unique index on each unique field's column, where
 * one row holds each entry: Strapi's schema sync creates it from the attribute's `column`, so two
 * requests at once cannot both store a value its validation checked.
 */
export const withUniqueIndexes = (
  ct: ContentType,
  attributes: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> => {
  if (!oneRowPerEntry(ct)) return attributes;
  const indexed = { ...attributes };
  for (const field of ct.fields) {
    const attribute = indexed[field.name];
    if (isIndexed(field) && attribute !== undefined)
      indexed[field.name] = {
        ...attribute,
        column: { ...(attribute.column as Record<string, unknown> | undefined), unique: true },
      };
  }
  return indexed;
};

const gap = (location: CapabilityGap["location"], why: string): CapabilityGap => ({
  feature: "uniqueIndex",
  location,
  severity: "downgrade",
  message: `"${location.field}" is unique, which Strapi checks in its validation alone (${why}): two requests at once can both store the same value`,
});

/**
 * A notice per column given a unique index: Strapi's schema sync creates it as Strapi starts, and
 * fails (Strapi with it) while rows already repeat a value, which an existing project must fix first.
 */
export const uniqueIndexNotices = (doc: IrDocument): readonly string[] =>
  ownTypes(doc)
    .filter(oneRowPerEntry)
    .flatMap((ct) =>
      ct.fields
        .filter(isIndexed)
        .map(
          (field) =>
            `Strapi creates a unique index on "${field.name}" of ${ct.name} as it starts, which fails, and stops Strapi starting, while rows already repeat a value: on an existing project, find and fix them first`,
        ),
    );

/** One gap per unique field that gets no unique index. */
export const uniqueIndexGaps = (doc: IrDocument): CapabilityGap[] => [
  ...ownTypes(doc)
    .filter(oneRowPerEntry)
    .flatMap((ct) =>
      ct.fields
        .filter((field) => isUnique(field) && isText(field))
        .map((field) =>
          gap(
            { contentType: ct.name, field: field.name },
            "Strapi keeps it in a text column, which a unique index cannot hold whole",
          ),
        ),
    ),
  ...ownTypes(doc)
    .filter((ct) => !oneRowPerEntry(ct))
    .flatMap((ct) =>
      ct.fields
        .filter(isUnique)
        .map((field) =>
          gap(
            { contentType: ct.name, field: field.name },
            ct.options?.draftPublish === true
              ? "a draft and its published version hold the same value"
              : "each locale's row may hold the same value",
          ),
        ),
    ),
  ...doc.components.flatMap((component) =>
    component.fields
      .filter(isUnique)
      .map((field) =>
        gap(
          { component: component.name, field: field.name },
          "a component's rows are shared by every entry's",
        ),
      ),
  ),
];
