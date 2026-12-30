import { readFileSync } from "node:fs";
import { withMarker } from "./marker";

/**
 * What a text field stated as `trim: true` keeps of a value, by example: the text without the white
 * space and invisible characters at its ends, and null (no value) where it holds nothing else.
 * Every target's trimming is tested against each vector, so a text means the same on all of them.
 */
export const TRIM_VECTORS: readonly { given: string; kept: string | null }[] = [
  { given: "plain", kept: "plain" },
  { given: "  two  words  ", kept: "two  words" },
  { given: "\t\r\n\v\ftext\f\v\n\r\t", kept: "text" },
  { given: "a\nb", kept: "a\nb" },
  // Next line, no-break space, ogham space, en quad to hair space, narrow and mathematical spaces.
  { given: "\u0085\u00a0\u1680text\u2000\u200a\u202f\u205f", kept: "text" },
  { given: "a\u00a0b", kept: "a\u00a0b" },
  { given: "\u2028\u2029\u3000text\u3000\u2029\u2028", kept: "text" },
  // Zero width space, non-joiner and joiner, direction marks, word joiner, byte order mark.
  { given: "\u200b\u200c\u200dtext\u200e\u200f\u2060\ufeff", kept: "text" },
  // A joiner inside an emoji, and between Persian letters, is part of the text.
  { given: " 👩‍💻 ", kept: "👩‍💻" },
  { given: "می‌خواهم\u200c", kept: "می‌خواهم" },
  // Soft hyphen, Mongolian vowel separator, Hangul fillers, blank Braille pattern.
  { given: "\u00ad\u180e\u3164text\uffa0\u115f\u2800", kept: "text" },
  // Beyond U+FFFF: a musical null notehead and a tag space are blank, an emoji is not.
  { given: "\u{1d159}😀text😀\u{e0020}", kept: "😀text😀" },
  { given: "\u0000text\u0000", kept: "text" },
  { given: "", kept: null },
  { given: " \u00a0\u200b\ufeff\u{1d159} ", kept: null },
  // Characters near the blank ones.
  { given: "\u0008\u001f\u00a1", kept: "\u0008\u001f\u00a1" },
  { given: "\u2010text\u2030", kept: "\u2010text\u2030" },
  { given: "\u{1f600}\u{1d158}", kept: "\u{1f600}\u{1d158}" },
];

/** The trimming a generated TypeScript project runs. */
export const trimmedTextSource = (): string =>
  withMarker(readFileSync(new URL("./runtime/trimmed-text.ts", import.meta.url), "utf8"));
