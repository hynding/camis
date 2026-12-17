import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

type AnyField = IrDocument["contentTypes"][number]["fields"][number];

const maxBytesOf = (field: AnyField): number | undefined =>
  field.type === "json" ? field.maxBytes : undefined;

/**
 * One gap per json field stating maxBytes, for a target (or part of one) that does not check it.
 * `consequence` says what happens instead ("Strapi's API takes a longer value").
 */
export const jsonMaxBytesGaps = (doc: IrDocument, consequence: string): CapabilityGap[] => {
  const gaps = (holder: CapabilityGap["location"], fields: readonly AnyField[]): CapabilityGap[] =>
    fields.flatMap((field) => {
      const maxBytes = maxBytesOf(field);
      return maxBytes === undefined
        ? []
        : [
            {
              feature: "jsonMaxBytes",
              location: { ...holder, field: field.name },
              severity: "downgrade",
              message: `"${field.name}" is bounded at ${maxBytes} bytes of JSON; ${consequence}`,
            },
          ];
    });
  return [
    ...doc.contentTypes.flatMap((ct) => gaps({ contentType: ct.name }, ct.fields)),
    ...doc.components.flatMap((c) => gaps({ component: c.name }, c.fields)),
  ];
};
