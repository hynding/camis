import { describe, expect, it } from "vitest";
import { trimmedText } from "./runtime/trimmed-text";
import { TRIM_VECTORS } from "./trim-vectors";

describe("trimmedText", () => {
  it.each(TRIM_VECTORS.map((v) => [JSON.stringify(v.given), v] as const))(
    "keeps of %s what every target keeps",
    (_name, { given, kept }) => {
      expect(trimmedText(given)).toBe(kept);
    },
  );

  it("takes off all JavaScript's own trim does", () => {
    for (let code = 0; code <= 0xffff; code++) {
      const character = String.fromCharCode(code);
      if (character.trim() === "") expect(trimmedText(`${character}a${character}`)).toBe("a");
    }
  });

  it("keeps half of a character and long white space inside a text", () => {
    expect(trimmedText(" \ud83d ")).toBe("\ud83d");
    expect(trimmedText("\ude00 ")).toBe("\ude00");
    const spaces = " ".repeat(200_000);
    expect(trimmedText(`a${spaces}b${spaces}`)).toBe(`a${spaces}b`);
  });
});
