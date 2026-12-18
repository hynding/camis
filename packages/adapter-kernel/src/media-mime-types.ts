import type { CapabilityGap, IrDocument } from "@camis/ir-schema";

type AnyField = IrDocument["contentTypes"][number]["fields"][number];

/**
 * One gap per media field stating mimeTypes, for a target (or part of one) that does not check
 * them. `consequence` says what happens instead ("a file of any type can be linked").
 */
export const mediaMimeTypesGaps = (doc: IrDocument, consequence: string): CapabilityGap[] => {
  const gaps = (holder: CapabilityGap["location"], fields: readonly AnyField[]): CapabilityGap[] =>
    fields.flatMap((field): CapabilityGap[] =>
      field.type === "media" && field.mimeTypes !== undefined
        ? [
            {
              feature: "mediaMimeTypes",
              location: { ...holder, field: field.name },
              severity: "downgrade",
              message: `"${field.name}" takes only files of type ${field.mimeTypes.join(", ")}; ${consequence}`,
            },
          ]
        : [],
    );
  return [
    ...doc.contentTypes.flatMap((ct) => gaps({ contentType: ct.name }, ct.fields)),
    ...doc.components.flatMap((c) => gaps({ component: c.name }, c.fields)),
  ];
};
