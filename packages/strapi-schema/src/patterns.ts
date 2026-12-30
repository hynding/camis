import rewritePattern from "regexpu-core";
import { patternOf } from "@camis/ir-schema";

/**
 * A pattern as an attribute's `regex`. Strapi compiles it with no flag, so a pattern read code
 * point by code point is written as one matching the same text without the u flag: a character
 * beyond U+FFFF as its two halves, a Unicode property as its characters.
 */
export const strapiPattern = (pattern: string): string => {
  const { source, flags } = patternOf(pattern);
  return flags === ""
    ? source
    : rewritePattern(source, flags, {
        unicodeFlag: "transform",
        unicodePropertyEscapes: "transform",
      });
};

/**
 * The pattern's source with each Unicode property written out as its characters, the same ones
 * `strapiPattern` writes, for a target whose regular expressions know another Unicode version.
 */
export const expandedPattern = (pattern: string): string => {
  const { source, flags } = patternOf(pattern);
  return flags !== "" && /\\p\{/i.test(source)
    ? rewritePattern(source, flags, { unicodePropertyEscapes: "transform" })
    : source;
};
