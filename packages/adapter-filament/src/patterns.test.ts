import { spawnSync } from "node:child_process";
import type { Field, IrDocument } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { emitField } from "./fields";
import { patternGaps, pcrePattern } from "./patterns";

const hasPhp = spawnSync("php", ["-v"]).status === 0;

/** Each value matched by PHP's preg_match, as the admin form (`~`) and the API (`/`) run it. */
const phpMatches = (pattern: string, values: readonly string[]): boolean[] => {
  const rule = /->regex\((.*?)\)(?:->|$)/s.exec(
    emitField({ type: "string", name: "code", pattern } as Field).formComponent,
  )![1]!;
  const run = spawnSync(
    "php",
    [
      "-r",
      `$v = json_decode(stream_get_contents(STDIN), true); echo json_encode(array_map(fn ($x) => preg_match(${rule}, $x), $v));`,
    ],
    { input: JSON.stringify(values), encoding: "utf8" },
  );
  return (JSON.parse(run.stdout) as (number | false)[]).map((matched) => {
    if (matched === false) throw new Error(`${pattern} does not compile: ${run.stderr}`);
    return matched === 1;
  });
};

const VALUES = [
  "",
  "a",
  "abc",
  "é",
  "naïve",
  "größe",
  "日本語",
  "٣",
  "3",
  "_",
  "a\n",
  "\n",
  "\r",
  "\u2028",
  " ",
  "\u00a0",
  "\u0085",
  "\u180e",
  "\ufeff",
  "\u200b",
  "[",
  "]",
  ":",
  "p{L}",
  "a b",
  "é b",
  "éb",
  "bé",
  "a{2",
  "aa",
  "~",
  "/",
  "-",
  "\u0000",
  "\uffff",
  "\\c",
  "c",
  "\u0001",
  "\u0011",
  "\u00ff",
  " 0",
  "a\u0001",
  "\u0008",
  "8",
  "11",
  "aba",
  "b",
  "ba",
];
const ASTRAL = ["😀", "😀😀", "😏", "𐐷", "a😀"];

// Each compared with JavaScript, where Strapi runs it.
describe.runIf(hasPhp)("a pattern in PHP matches what it matches in JavaScript", () => {
  it.each([
    "^[a-z]+$",
    "^[äöüßa-z]+$",
    "^é$",
    "^\\w+$",
    "^\\W$",
    "^\\d$",
    "^\\D$",
    "^\\s$",
    "^\\S$",
    "^[\\s\\d]$",
    "^[^\\s\\w]$",
    "^[\\W]$",
    "^[\\D\\S]$",
    "^.$",
    "\\bb$",
    "\\Bb",
    "^\\u00e9$",
    "^\\x61$",
    "^[\\u00e0-\\u00ff]$",
    "^\\0$",
    "^[[:]$",
    "^[^]$",
    "^[]$",
    "^a{2$",
    "^a{2}$",
    "^[~/]$",
    "^\\/$",
    "^\\e$",
    "^[\\b]$",
    "^(?<x>a)\\k<x>$",
    "^\\-$",
    "^\\cJ$",
    // Not followed by a letter, \\c is a backslash and a c, but in a class a digit's control.
    "^\\c$",
    "^\\c?$",
    "^[\\c]$",
    "^[\\c1]$",
    "\\bb",
    "a\\b",
    // A number no group has is a character's octal code, or the digit itself.
    "^\\1$",
    "^\\10$",
    "^\\8$",
    // An octal code ends at \\377, so a third digit past it is one.
    "^\\377$",
    "^\\400$",
    // In a class a number is never a group.
    "^(a)[\\1]$",
    "^\\61\\61$",
    "^[\\1\\8]$",
    "^(a)(b)\\1$",
    // A group that took no part matches nothing, wherever it stands.
    "^(a)?b\\1$",
    "^\\1(a)$",
    "^(?<x>a)?b\\k<x>$",
    "^\\k<x$|^8$",
    "(?<=^|a)b",
    "(?<!a{2}|b)c",
    "(?<=(?:a|b)[^])b",
  ])("%s", (pattern) => {
    expect(phpMatches(pattern, VALUES)).toEqual(
      VALUES.map((value) => new RegExp(pattern).test(value)),
    );
  });

  it.each(["^[😀-😎]$", "^\\u{1F600}+$", "^\\p{L}+$", "^[^\\p{L}]$", "^\\p{L}.$", "^\\P{L}$"])(
    "%s, read code point by code point",
    (pattern) => {
      const values = [...VALUES, ...ASTRAL];
      expect(phpMatches(pattern, values)).toEqual(
        values.map((value) => new RegExp(pattern, "u").test(value)),
      );
    },
  );

  // A pair written half by half, as a project had to for Strapi.
  it("joins the two halves of a pair", () => {
    expect(phpMatches("^\\ud83d\\ude00$", ["😀", "😎"])).toEqual([true, false]);
  });
});

describe("a pattern as PCRE", () => {
  it("is the source where PCRE reads it alike", () => {
    for (const pattern of ["^[a-z0-9]+(-[a-z0-9]+)*$", "^#[0-9a-fA-F]{6}$", "^(/x|https://y)$"])
      expect(pcrePattern(pattern)).toBe(pattern);
  });

  it("is undefined where it names half of a surrogate pair, which PCRE cannot", () => {
    expect(pcrePattern("^\\ud83d[\\ude00-\\ude4f]$")).toBeUndefined();
    expect(pcrePattern("^[\\ud83d\\ude00]$")).toBeUndefined();
  });

  const gapsOf = (pattern: string) =>
    patternGaps({
      version: 1,
      contentTypes: [
        { name: "Item", kind: "collection", fields: [{ type: "string", name: "code", pattern }] },
      ],
      components: [{ name: "Part", fields: [{ type: "string", name: "code", pattern }] }],
    } as IrDocument);

  // Every write of the field would fail on one PHP does not compile.
  it.each([
    ["(?<=a+)b", "looks behind for text of no one length"],
    ["(?<!a|b?)c", "looks behind for text of no one length"],
    ["(?<=(?:a|bc))d", "looks behind for text of no one length"],
    ["(a)(?<=\\1)b", "looks behind for text of no one length"],
    ["(?:x(?<=(a|bc)d))", "looks behind for text of no one length"],
    ["^a{70000}$", "repeats a part more than 65535 times"],
    ["^a{70000,}$", "repeats a part more than 65535 times"],
    ["^(?<größe>a)$", 'names a group "größe"'],
  ])("is an error naming the field where PCRE does not compile it: %s", (pattern, why) => {
    expect(pcrePattern(pattern)).toBeUndefined();
    const gaps = gapsOf(pattern);
    expect(gaps.map(({ feature, severity, location }) => [feature, severity, location])).toEqual([
      ["patternSyntax", "error", { contentType: "Item", field: "code" }],
      ["patternSyntax", "error", { component: "Part", field: "code" }],
    ]);
    expect(gaps[0]!.message).toContain(why);
  });

  it("is no gap where PCRE compiles it, a branch at a time in a lookbehind", () => {
    for (const pattern of ["(?<=a|bc)d", "(?<=[ab]{2}(?:c|d)$)", "^a{65535}$", "(?<!^(?=a+))b"])
      expect(gapsOf(pattern)).toEqual([]);
  });

  it("keeps the error of half a pair, which can be written otherwise", () => {
    expect(gapsOf("^[\\ud83d]$").map((g) => g.feature)).toEqual([
      "patternSurrogate",
      "patternSurrogate",
    ]);
  });
});
