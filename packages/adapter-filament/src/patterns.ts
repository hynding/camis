import regjsparser, { type RootNode } from "regjsparser";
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
  /\\(?:u\{([0-9A-Fa-f]+)\}|u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|c([A-Za-z])|(0[0-7]{0,2})|([1-9][0-9]*)|k<([A-Za-z0-9_]+)>|([^]))|[^]/gu;
const QUANTIFIER = /^(?:[*+?]|\{\d+(?:,\d*)?\})/;

const FEATURES = { lookbehind: true, namedGroups: true, unicodePropertyEscape: true } as const;
type Node = RootNode<typeof FEATURES>;

const parsed = (source: string, unicode: boolean): Node =>
  regjsparser.parse(source, unicode ? "u" : "", FEATURES) as Node;

const partsOf = (node: Node): readonly Node[] => ("body" in node ? (node.body as Node[]) : []);

/** The groups a number refers to, and the names of those that have one. */
const groupsOf = (node: Node): { count: number; names: string[] } => {
  const inner = partsOf(node).map(groupsOf);
  const own = node.type === "group" && node.behavior === "normal" ? node : undefined;
  return {
    count: inner.reduce((sum, { count }) => sum + count, own === undefined ? 0 : 1),
    names: [
      ...(own?.name === undefined ? [] : [own.name.value]),
      ...inner.flatMap(({ names }) => names),
    ],
  };
};

/** How many characters a part matches, where that is one number. */
const widthOf = (node: Node): number | undefined => {
  const total = () =>
    partsOf(node).reduce<number | undefined>((sum, part) => {
      const width = widthOf(part);
      return sum === undefined || width === undefined ? undefined : sum + width;
    }, 0);
  switch (node.type) {
    case "anchor":
      return 0;
    case "value":
      // The two halves of a pair are one character.
      return isHigh(node.codePoint) ? 0 : 1;
    case "characterClass":
      return node.body.length === 0 && !node.negative ? 0 : 1;
    case "group":
      return node.behavior === "normal" || node.behavior === "ignore" ? total() : 0;
    case "alternative":
      return total();
    case "disjunction": {
      const [first, ...others] = node.body.map((branch) => widthOf(branch as Node));
      return others.every((width) => width === first) ? first : undefined;
    }
    case "quantifier": {
      const width = total();
      return width === undefined || node.min !== node.max ? undefined : width * node.min;
    }
    case "reference":
      return undefined;
    default:
      return 1;
  }
};

/** Whether a lookbehind's text is of one length in each of its branches, as PCRE needs it. */
const isBounded = (node: Node): boolean =>
  partsOf(node).every((part) =>
    (part.type === "disjunction" ? partsOf(part) : [part]).every(
      (branch) => widthOf(branch) !== undefined,
    ),
  );

const MOST_REPEATS = 65535;
const PCRE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

/** What a pattern does that JavaScript compiles and PCRE does not. */
const uncompiled = (node: Node): string | undefined => {
  if (node.type === "group") {
    if (/ookbehind$/.test(node.behavior) && !isBounded(node))
      return "looks behind for text of no one length";
    if (node.behavior === "normal" && node.name !== undefined && !PCRE_NAME.test(node.name.value))
      return `names a group "${node.name.value}", not a word of up to 32 letters a to z, digits and underscores`;
  }
  if (node.type === "quantifier" && Math.max(node.min, node.max ?? 0) > MOST_REPEATS)
    return `repeats a part more than ${MOST_REPEATS} times`;
  for (const part of partsOf(node)) {
    const why = uncompiled(part);
    if (why !== undefined) return why;
  }
  return undefined;
};

/** A number no group has, as JavaScript reads it: a character's octal code and what follows it. */
const octalAndRest = (digits: string): { code?: number; rest: string } => {
  const octal = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(digits)?.[0];
  return octal === undefined
    ? { rest: digits }
    : { code: parseInt(octal, 8), rest: digits.slice(octal.length) };
};

/** A pattern PCRE reads as JavaScript does, or what keeps it from one. */
type Translation = { source: string } | { feature: string; why: string };

const HALF_A_PAIR: Translation = {
  feature: "patternSurrogate",
  why: "names half of a surrogate pair (\\ud800 to \\udfff), which PHP's regular expressions cannot; write the character itself, or as \\u{1F600}",
};

const translated = (pattern: string): Translation => {
  const source = expandedPattern(pattern);
  const unicode = patternOf(pattern).flags === "u";
  const tree = parsed(source, unicode);
  const why = uncompiled(tree);
  if (why !== undefined)
    return {
      feature: "patternSyntax",
      why: `${why}, which PHP's regular expressions do not compile; write it without`,
    };
  const groups = groupsOf(tree);
  let out = "";
  let inClass = false;
  let classStart = 0;
  // Whether the last item of the class was a shorthand, beside which a hyphen is itself.
  let afterShorthand = false;
  let high: number | undefined;
  // Where the last item ended, if it took the character after its token too.
  let consumed = 0;
  const shorthandAhead = (at: number): boolean => /^\\[dDwWsS]/.test(source.slice(at));

  for (const match of source.matchAll(TOKEN)) {
    const [token, braced, four, two, control, octal, decimal, name, other] = match;
    const end = match.index + token.length;
    if (consumed > match.index) continue;
    const number =
      decimal === undefined || (!inClass && Number(decimal) <= groups.count)
        ? undefined
        : octalAndRest(decimal);
    const code =
      (braced ?? four ?? two)
        ? parseInt((braced ?? four ?? two)!, 16)
        : control !== undefined
          ? control.toUpperCase().charCodeAt(0) - 64
          : octal !== undefined
            ? parseInt(octal, 8)
            : number?.code;

    if (high !== undefined) {
      const joins = code !== undefined && isLow(code);
      // Without the u flag a class holds the halves apart, and a quantifier repeats the second.
      if (!joins || (!unicode && (inClass || QUANTIFIER.test(source.slice(end)))))
        return HALF_A_PAIR;
      out += point((high - 0xd800) * 0x400 + (code - 0xdc00) + 0x10000);
      high = undefined;
      continue;
    }
    if (code !== undefined && isHigh(code)) {
      high = code;
      continue;
    }
    if (code !== undefined && isLow(code)) return HALF_A_PAIR;
    if (token.length === 1 && (isHigh(token.charCodeAt(0)) || isLow(token.charCodeAt(0))))
      return HALF_A_PAIR;

    const wasShorthand = afterShorthand;
    afterShorthand = false;
    if (code !== undefined || number !== undefined) {
      out += (code === undefined ? "" : point(code)) + (number?.rest ?? "");
    } else if (decimal !== undefined) {
      // One to a group that took no part matches nothing here, and fails in PCRE.
      out += `(?(${decimal})\\${decimal})`;
    } else if (name !== undefined) {
      out += groups.names.includes(name) ? `(?(<${name}>)\\k<${name}>)` : `k<${name}>`;
    } else if (other !== undefined) {
      const items = SHORTHANDS[other];
      if (items !== undefined) {
        out += inClass ? items : `[${items}]`;
        afterShorthand = inClass;
      } else if (other === "b") out += inClass ? point(8) : BOUNDARY;
      else if (other === "B" && !inClass) out += NOT_BOUNDARY;
      else if (other === "v") out += point(0xb);
      else if (other === "c") {
        // In a class, a digit's or underscore's control character; else the backslash is one.
        const next = inClass ? /^[0-9_]/.exec(source.slice(end))?.[0] : undefined;
        if (next === undefined) out += "\\\\c";
        else {
          out += point(next.charCodeAt(0) % 32);
          consumed = end + next.length;
        }
      }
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
  return high === undefined ? { source: out } : HALF_A_PAIR;
};

/**
 * A pattern's source as PCRE reads the same with PHP's u and D flags; undefined where PCRE cannot
 * (`patternGaps` says why). A pattern PCRE reads as JavaScript does is returned as it stands.
 *
 * Two differences are left. A pattern read without JavaScript's u flag (`patternOf`) counts a
 * character beyond U+FFFF in the text as two, so that `^.$` refuses an emoji there and takes it
 * here; one that names such a character or a property counts it as one in both. And JavaScript
 * empties a repeated part's groups each time round while PCRE keeps what they last held, so that
 * a reference to one may differ: `^(?:(a)|b)*\1$` takes `ab` there and refuses it here.
 */
export const pcrePattern = (pattern: string): string | undefined => {
  const result = translated(pattern);
  return "source" in result ? result.source : undefined;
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
    fields.flatMap((f) => {
      const result = typeof f.pattern === "string" ? translated(f.pattern) : undefined;
      return result === undefined || "source" in result
        ? []
        : [
            {
              feature: result.feature,
              location: { ...location, field: f.name },
              severity: "error" as const,
              message: `the pattern of "${f.name}" ${result.why}`,
            },
          ];
    });
  return [
    ...doc.contentTypes.flatMap((ct) => gaps({ contentType: ct.name }, ct.fields)),
    ...doc.components.flatMap((c) => gaps({ component: c.name }, c.fields)),
  ];
};
