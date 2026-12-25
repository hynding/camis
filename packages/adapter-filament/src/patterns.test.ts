import { spawnSync } from "node:child_process";
import type { Field } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { emitField } from "./fields";
import { pcrePattern } from "./patterns";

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
  "a{2",
  "aa",
  "~",
  "/",
  "-",
  "\u0000",
  "\uffff",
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
});
