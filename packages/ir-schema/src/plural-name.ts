/** What a plural is once its words are parted by hyphens, as a path segment needs it. */
const ROUTABLE = /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/;

/**
 * A plural as every target can use it: a path segment, a table and a class are named by it, and
 * Strapi does not start on one that is not kebab-case. Accents are dropped and every other run of
 * characters becomes a hyphen; undefined where that leaves no name beginning with a letter.
 */
export const routablePlural = (plural: string): string | undefined => {
  const words = plural
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return ROUTABLE.test(words) ? words : undefined;
};
