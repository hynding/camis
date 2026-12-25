import type { ContentType, IrError } from "@camis/ir-schema";
import { snakeCase } from "./inflect";
import { finalPlural } from "./normalize";

/** A name as a path has it: its words lowered and parted by hyphens. */
const pathName = (name: string): string => snakeCase(name).replace(/[_\s]+/g, "-");

/**
 * A name as the targets tell it from another: two alike would name the same files, or keep Strapi
 * from starting. A class name drops the hyphen before a digit, and Strapi puts one between any
 * digit and letter as it compares, so none beside a digit tells two names apart.
 */
const nameKey = (name: string): string => pathName(name).replace(/-(?=\d)|(?<=\d)-/g, "");

/** One error per type whose plural another type before it has, or any other is named by. */
export const duplicatePlurals = (contentTypes: readonly ContentType[]): IrError[] => {
  // The media library's own type names nothing by its plural.
  const types = contentTypes.filter((ct) => ct.builtin !== "file");
  const first = new Map<string, ContentType>();
  return types.flatMap((ct): IrError[] => {
    const plural = finalPlural(ct);
    const key = nameKey(plural);
    const other = first.get(key);
    if (other === undefined) first.set(key, ct);
    const refused = (why: string): IrError[] => [
      {
        code: "duplicate_plural_name",
        message: `the plural "${ct.names?.plural ?? plural}" of content type "${ct.name}" becomes "${pathName(plural)}", ${why}, so state another in names.plural`,
        location: { contentType: ct.name },
        path: [],
      },
    ];
    // A name used twice is an error of its own.
    if (other !== undefined && other.name !== ct.name)
      return refused(
        `as "${other.names?.plural ?? finalPlural(other)}" of "${other.name}" does; both would name one API path and one table`,
      );
    // Strapi compares the names of the project's own types, not of its users.
    const named =
      ct.builtin === undefined
        ? types.find(
            (t) => t.builtin === undefined && t.name !== ct.name && nameKey(t.name) === key,
          )
        : undefined;
    return named === undefined
      ? []
      : refused(`which "${named.name}" is named by; Strapi does not start on two such names`);
  });
};
