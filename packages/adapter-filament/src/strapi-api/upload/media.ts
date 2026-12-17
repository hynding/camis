import type { ApiStyle, StorageLayout } from "@camis/adapter-kernel";
import type { CapabilityGap, ContentType, Field, IrDocument } from "@camis/ir-schema";
import type { IrBundle } from "@camis/permissions";

/** The media library a document's media fields use when it declares no builtin file type. */
const IMPLICIT_FILE: ContentType = {
  name: "File",
  kind: "collection",
  builtin: "file",
  fields: [],
};

export const mediaFields = (ct: ContentType) => ct.fields.filter((f) => f.type === "media");

const MEDIA_KINDS = ["image", "video", "audio", "file"] as const;

/** What a media field takes beyond any file: the kinds and the MIME types it is narrowed to. */
export interface MediaFileTypes {
  allowedTypes?: string[];
  mimeTypes?: string[];
}

/**
 * A media field's allowedTypes, in a stable order (none when it takes every kind, as Strapi reads
 * it), and its mimeTypes.
 */
export const mediaFileTypes = (field: Field): MediaFileTypes => {
  if (field.type !== "media") return {};
  const kinds = MEDIA_KINDS.filter((kind) => field.allowedTypes?.includes(kind));
  return {
    ...(field.allowedTypes === undefined || kinds.length === MEDIA_KINDS.length
      ? {}
      : { allowedTypes: kinds }),
    ...(field.mimeTypes === undefined ? {} : { mimeTypes: [...field.mimeTypes] }),
  };
};

const phpList = (values: readonly string[]): string =>
  `[${values.map((v) => `'${v}'`).join(", ")}]`;

/** The arguments the admin's MediaPicker takes after the field: one or many, and what it takes. */
export const mediaPickerArguments = (m: { multiple: boolean } & MediaFileTypes): string =>
  [
    `multiple: ${m.multiple}`,
    ...(m.allowedTypes === undefined ? [] : [`allowedTypes: ${phpList(m.allowedTypes)}`]),
    ...(m.mimeTypes === undefined ? [] : [`mimeTypes: ${phpList(m.mimeTypes)}`]),
  ].join(", ");

export interface MediaPlan {
  /** The builtin file type, declared or implied by a media field; undefined without a library. */
  file: ContentType | undefined;
  gaps: CapabilityGap[];
}

/**
 * Whether the project has a media library, and its type. Only the Strapi API style on the laravel
 * storage layout keeps one: the Laravel API style stores a media field as a path column, and the
 * Strapi storage layout reports media as a gap of its own. Under roles, a library no grant opens
 * is reported: nobody could upload, list or link its files through the API.
 */
export const mediaPlan = (
  bundle: IrBundle,
  apiStyle: ApiStyle,
  storage: StorageLayout,
): MediaPlan => {
  const doc: IrDocument = bundle.document;
  if (apiStyle !== "strapi" || storage === "strapi") return { file: undefined, gaps: [] };
  const declared = doc.contentTypes.find((ct) => ct.builtin === "file");
  const used = doc.contentTypes.some(
    (ct) => ct.builtin === undefined && mediaFields(ct).length > 0,
  );
  if (declared === undefined && !used) return { file: undefined, gaps: [] };
  const file = declared ?? IMPLICIT_FILE;
  const granted = bundle.roles.some((r) => r.grants.some((g) => g.contentType === file.name));
  const gaps: CapabilityGap[] =
    bundle.roles.length > 0 && !granted
      ? [
          {
            feature: "media",
            location: { contentType: file.name },
            severity: "downgrade",
            message: `no role is granted the media library${declared === undefined ? ` (declare a content type with builtin: "file" to grant it)` : ` ("${file.name}")`}, so its files cannot be uploaded or listed through the API (entries still read and link their media, as on Strapi)`,
          },
        ]
      : [];
  return { file, gaps };
};

/** The repeatable components whose items link files, which go with the entry, links and all. */
export const mediaComponentsConstant = (relations: readonly string[]): string =>
  `    public const MEDIA_COMPONENTS = [${relations.map((r) => `'${r}'`).join(", ")}];`;
