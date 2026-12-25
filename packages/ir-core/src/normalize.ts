import { routablePlural, type ContentType, type IrDocument } from "@camis/ir-schema";
import { humanize, pluralize, snakeCase } from "./inflect";

const DEFAULT_OPTIONS = { draftPublish: false, timestamps: true, softDelete: false };

/** The stated plural as a path can hold it; `parseDocument` refuses one that cannot be made so. */
const statedPlural = (plural: string | undefined): string | undefined =>
  plural === undefined ? undefined : (routablePlural(plural) ?? plural);

/** A type's plural as its author stated it, or derived from its name, as `normalize` holds it. */
export const finalPlural = (ct: ContentType): string =>
  statedPlural(ct.names?.plural) ?? pluralize(ct.name);

const normalizeContentType = (ct: ContentType): ContentType => ({
  ...ct,
  names: {
    display: ct.names?.display ?? humanize(ct.name),
    plural: finalPlural(ct),
    collection: ct.names?.collection ?? snakeCase(pluralize(ct.name)),
  },
  options: { ...DEFAULT_OPTIONS, ...ct.options },
});

export const normalize = (doc: IrDocument): IrDocument => ({
  ...doc,
  contentTypes: doc.contentTypes.map(normalizeContentType),
});
