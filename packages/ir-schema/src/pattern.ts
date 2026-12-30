/**
 * How a field's pattern is read. A pattern is a JavaScript regular expression's source. One that
 * names a character beyond U+FFFF (written as itself, as \u{1F600}, or by a Unicode property,
 * \p{L}) is read code point by code point, as with the u flag: read without it, such a character
 * is two halves and \p{L} the letter p.
 */
const NAMES_UNICODE = /^(?:[^\\]|\\[^])*?(?:[\ud800-\udfff]|\\(?:u\{|[pP]\{))/;

/** ASCII punctuation the u flag lets a backslash escape: the syntax characters and the slash. */
const SYNTAX = new Set("^$\\.*+?()[]{}|/");

/** The source without the escapes of other punctuation (\' or \!), which the u flag refuses. */
const withoutIdleEscapes = (source: string): string => {
  let inClass = false;
  return source.replace(/\\([^])|[[\]]/g, (token: string, escaped: string | undefined) => {
    if (escaped === undefined) {
      inClass = token === "[" || (inClass && token !== "]");
      return token;
    }
    if (/[A-Za-z0-9]/.test(escaped) || SYNTAX.has(escaped)) return token;
    return escaped === "-" && inClass ? token : escaped;
  });
};

export interface Pattern {
  source: string;
  flags: "" | "u";
}

/** A field's pattern as JavaScript compiles it: `new RegExp(source, flags)`. */
export const patternOf = (pattern: string): Pattern =>
  NAMES_UNICODE.test(pattern)
    ? { source: withoutIdleEscapes(pattern), flags: "u" }
    : { source: pattern, flags: "" };
