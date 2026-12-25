import { patternOf } from "@camis/ir-schema";
import { describe, expect, it } from "vitest";
import { toAttribute } from "./attributes";
import { expandedPattern, strapiPattern } from "./patterns";

/** As Strapi compiles an attribute's regex: with no flag. */
const strapiMatches = (pattern: string, value: string): boolean =>
  new RegExp(strapiPattern(pattern)).test(value);

// #160: Strapi compiles `new RegExp(attribute.regex)`, which has no u flag to ask for.
describe("a pattern on Strapi", () => {
  it.each([
    ["^[😀-😎a-z]+$", ["😀", "a😎b"], ["😏", "\ud83d", "A", ""]],
    ["^\\u{1F600}{2}$", ["😀😀"], ["😀", "u{1F600}{2}"]],
    ["^\\p{L}+$", ["日本語", "Ωμέγα", "𐐷", "é"], ["p{L}", "a1", "😀"]],
    ["^[^😀]{1,2}$", ["a", "😎😎"], ["😀", "abc"]],
    ["^\\p{L}.$", ["a😀"], ["a", "a\n"]],
  ])("%s matches code points as the Unicode reading does", (pattern, matching, others) => {
    const { source, flags } = patternOf(pattern);
    for (const value of matching) expect(strapiMatches(pattern, value), value).toBe(true);
    for (const value of others) expect(strapiMatches(pattern, value), value).toBe(false);
    for (const value of [...matching, ...others])
      expect(new RegExp(source, flags).test(value), value).toBe(strapiMatches(pattern, value));
  });

  it("is written as it stands where it names no such character", () => {
    for (const pattern of ["^[a-z]+$", "^[äöü]+$", "^[^\\s]*\\.$", "^\\ud83d[\\ude00-\\ude4f]$"])
      expect(strapiPattern(pattern)).toBe(pattern);
  });

  it("reaches the attribute's regex", () => {
    const { regex } = toAttribute({ type: "string", name: "mood", pattern: "^[😀-😎]$" });
    expect(regex).toBe("^(?:\\uD83D[\\uDE00-\\uDE0E])$");
  });

  it("spells a property out as its characters, for a target whose own Unicode version differs", () => {
    expect(expandedPattern("^[a-z]$")).toBe("^[a-z]$");
    expect(expandedPattern("^[😀-😎]$")).toBe("^[😀-😎]$");
    const letters = expandedPattern("^\\p{Script=Thai}$");
    expect(letters).not.toContain("\\p");
    expect(new RegExp(letters, "u").test("ก")).toBe(true);
  });
});
