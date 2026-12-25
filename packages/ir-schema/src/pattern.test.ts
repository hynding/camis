import { describe, expect, it } from "vitest";
import { field } from "./fields";
import { patternOf } from "./pattern";

const accepts = (pattern: string): boolean =>
  field.safeParse({ type: "string", name: "code", pattern }).success;

// #160: a pattern is read code point by code point once it names a character beyond U+FFFF.
describe("a pattern naming characters beyond U+FFFF", () => {
  it("takes a range of them, a code point escape and a Unicode property", () => {
    for (const pattern of ["^[😀-😎a-z]+$", "^\\u{1F600}$", "^\\p{L}+$", "^\\P{Lu}*$"])
      expect(accepts(pattern), pattern).toBe(true);
  });

  it("refuses one that is no regular expression read so", () => {
    for (const pattern of ["^[😎-😀]$", "^\\p{Nonsense}$", "^\\u{110000}$"])
      expect(accepts(pattern), pattern).toBe(false);
  });

  it("reads as Unicode only what names such a character", () => {
    expect(patternOf("^[a-z]+$").flags).toBe("");
    expect(patternOf("^[äöü]+$").flags).toBe("");
    // An escaped backslash before p{L}, and the halves of a pair written one by one.
    expect(patternOf("^\\\\p{L}$").flags).toBe("");
    expect(patternOf("^\\ud83d[\\ude00-\\ude4f]$").flags).toBe("");
    expect(patternOf("^[😀]$").flags).toBe("u");
    expect(patternOf("^\\p{L}$").flags).toBe("u");
  });

  it("keeps the escapes of punctuation the Unicode reading does not take", () => {
    expect(patternOf("^[\\p{L}\\'\\- ]+\\!$").source).toBe("^[\\p{L}'\\- ]+!$");
    expect(accepts("^[\\p{L}\\'\\- ]+\\!\\-$")).toBe(true);
  });
});
