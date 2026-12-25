import { patternOf, type CapabilityGap, type IrDocument } from "@camis/ir-schema";
import { expandedPattern } from "@camis/strapi-schema";

/**
 * What JavaScript's shorthands stand for, as a class's items: PCRE with PHP's u flag reads \w and
 * \d as every script's letters and digits, and \s as another set of white space.
 */
const DIGIT = "0-9";
const NOT_DIGIT = "\\x{0}-\\x{2F}\\x{3A}-\\x{10FFFF}";
const WORD = "A-Za-z0-9_";
const NOT_WORD = "\\x{0}-\\x{2F}\\x{3A}-\\x{40}\\x{5B}-\\x{5E}\\x{60}\\x{7B}-\\x{10FFFF}";
const SPACE =
  "\\x{9}-\\x{D}\\x{20}\\x{A0}\\x{1680}\\x{2000}-\\x{200A}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}\\x{FEFF}";
const NOT_SPACE =
  "\\x{0}-\\x{8}\\x{E}-\\x{1F}\\x{21}-\\x{9F}\\x{A1}-\\x{167F}\\x{1681}-\\x{1FFF}\\x{200B}-\\x{2027}\\x{202A}-\\x{202E}\\x{2030}-\\x{205E}\\x{2060}-\\x{2FFF}\\x{3001}-\\x{FEFE}\\x{FF00}-\\x{10FFFF}";

const SHORTHANDS: Readonly<Record<string, string>> = {
  d: DIGIT,
  D: NOT_DIGIT,
  w: WORD,
  W: NOT_WORD,
  s: SPACE,
  S: NOT_SPACE,
};

const WORD_START = `(?<![${WORD}])(?=[${WORD}])`;
const WORD_END = `(?<=[${WORD}])(?![${WORD}])`;
const BOUNDARY = `(?:${WORD_START}|${WORD_END})`;
const NOT_BOUNDARY = `(?!${BOUNDARY})`;

const point = (code: number): string => `\\x{${code.toString(16).toUpperCase()}}`;
const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** One escape, class delimiter or character of the source, with what follows a backslash. */
const TOKEN =
  /\\(?:u\{([0-9A-Fa-f]+)\}|u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|c([A-Za-z])|(0[0-7]{0,2})|(k<)|([^]))|[^]/gu;
const QUANTIFIER = /^(?:[*+?]|\{\d+(?:,\d*)?\})/;

/**
 * A pattern's source as PCRE reads the same with PHP's u and D flags; undefined where it names
 * half of a surrogate pair, which PCRE's UTF mode cannot. A pattern PCRE reads as JavaScript does
 * is returned as it stands.
 */
export const pcrePattern = (pattern: string): string | undefined => {
  const source = expandedPattern(pattern);
  const unicode = patternOf(pattern).flags === "u";
  let out = "";
  let inClass = false;
  let classStart = 0;
  // Whether the last item of the class was a shorthand, beside which a hyphen is itself.
  let afterShorthand = false;
  let high: number | undefined;
  const shorthandAhead = (at: number): boolean => /^\\[dDwWsS]/.test(source.slice(at));

  for (const match of source.matchAll(TOKEN)) {
    const [token, braced, four, two, control, octal, named, other] = match;
    const end = match.index + token.length;
    const code =
      (braced ?? four ?? two)
        ? parseInt((braced ?? four ?? two)!, 16)
        : control !== undefined
          ? control.toUpperCase().charCodeAt(0) - 64
          : octal !== undefined
            ? parseInt(octal, 8)
            : undefined;

    if (high !== undefined) {
      const joins = code !== undefined && isLow(code);
      // Without the u flag a class holds the halves apart, and a quantifier repeats the second.
      if (!joins || (!unicode && (inClass || QUANTIFIER.test(source.slice(end))))) return undefined;
      out += point((high - 0xd800) * 0x400 + (code - 0xdc00) + 0x10000);
      high = undefined;
      continue;
    }
    if (code !== undefined && isHigh(code)) {
      high = code;
      continue;
    }
    if (code !== undefined && isLow(code)) return undefined;
    if (token.length === 1 && (isHigh(token.charCodeAt(0)) || isLow(token.charCodeAt(0))))
      return undefined;

    const wasShorthand = afterShorthand;
    afterShorthand = false;
    if (code !== undefined) {
      out += point(code);
    } else if (named !== undefined) {
      out += token;
    } else if (other !== undefined) {
      const items = SHORTHANDS[other];
      if (items !== undefined) {
        out += inClass ? items : `[${items}]`;
        afterShorthand = inClass;
      } else if (other === "b") out += inClass ? point(8) : BOUNDARY;
      else if (other === "B" && !inClass) out += NOT_BOUNDARY;
      else if (other === "v") out += point(0xb);
      // A letter JavaScript gives no meaning is itself; PCRE gives most of them one.
      else out += /[A-Za-z]/.test(other) && !"fnrt".includes(other) ? other : token;
    } else if (inClass) {
      if (token === "]") {
        const body = out.slice(classStart);
        // An empty class matches nothing, and a negated empty one anything.
        if (body === "[") out = `${out.slice(0, classStart)}(?!)`;
        else if (body === "[^") out = `${out.slice(0, classStart)}[${point(0)}-${point(0x10ffff)}]`;
        else out += token;
        inClass = false;
      } else if (token === "[") out += "\\[";
      else if (token === "-" && (wasShorthand || shorthandAhead(end))) out += "\\-";
      else out += token;
    } else if (token === "[") {
      classStart = out.length;
      inClass = true;
      out += token;
    } else if (token === ".") {
      out += "[^\\n\\r\\x{2028}\\x{2029}]";
    } else if (token === "{" && !QUANTIFIER.test(source.slice(match.index))) {
      out += "\\{";
    } else {
      out += token;
    }
  }
  return high === undefined ? out : undefined;
};

/** A PCRE source delimited by `~`, with every unescaped `~` in it escaped. */
const delimited = (source: string): string => {
  let out = "";
  let escaped = false;
  for (const ch of source) {
    out += ch === "~" && !escaped ? "\\~" : ch;
    escaped = ch === "\\" && !escaped;
  }
  return `~${out}~`;
};

/**
 * A pattern as a form's `regex` rule: u, so it reads characters and not bytes, and D, so `$`
 * matches only at the very end, as JavaScript's does, not before a final newline. Undefined where
 * PCRE cannot name what the pattern names (`patternGaps` reports it).
 */
export const pcreRule = (pattern: string): string | undefined => {
  const source = pcrePattern(pattern);
  return source === undefined ? undefined : `${delimited(source)}uD`;
};

/** An `error` gap for each pattern PCRE cannot match: every write of the field would fail. */
export const patternGaps = (doc: IrDocument): CapabilityGap[] => {
  const gaps = (
    location: CapabilityGap["location"],
    fields: readonly { name: string; pattern?: unknown }[],
  ): CapabilityGap[] =>
    fields.flatMap((f) =>
      typeof f.pattern !== "string" || pcrePattern(f.pattern) !== undefined
        ? []
        : [
            {
              feature: "patternSurrogate",
              location: { ...location, field: f.name },
              severity: "error" as const,
              message: `the pattern of "${f.name}" names half of a surrogate pair (\\ud800 to \\udfff), which PHP's regular expressions cannot; write the character itself, or as \\u{1F600}`,
            },
          ],
    );
  return [
    ...doc.contentTypes.flatMap((ct) => gaps({ contentType: ct.name }, ct.fields)),
    ...doc.components.flatMap((c) => gaps({ component: c.name }, c.fields)),
  ];
};
