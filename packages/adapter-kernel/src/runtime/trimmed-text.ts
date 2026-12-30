// The text of a field stated as trim: true (issue #160), copied into each generated TypeScript
// project that states one. White space and the characters that show as nothing are taken off both
// ends; those inside are kept. Every target takes off the same ones (camis's TRIM_VECTORS): the
// code points Laravel's Str::trim does, which a Laravel app applies to every request, and which
// include all JavaScript's String.trim does.

const BLANK: readonly (readonly [number, number])[] = [
  [0x0000, 0x0000],
  [0x0009, 0x000d],
  [0x0020, 0x0020],
  [0x0085, 0x0085],
  [0x00a0, 0x00a0],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x1680, 0x1680],
  [0x17b4, 0x17b5],
  [0x180e, 0x180e],
  [0x2000, 0x200f],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x2065],
  [0x206a, 0x206f],
  [0x2800, 0x2800],
  [0x3000, 0x3000],
  [0x3164, 0x3164],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0x1d159, 0x1d159],
  [0x1d173, 0x1d17a],
  [0xe0020, 0xe0020],
];

const isBlank = (code: number): boolean => BLANK.some(([from, to]) => code >= from && code <= to);

/** The character ending just before `end`: both halves of one beyond U+FFFF. */
const lastCodePoint = (text: string, end: number): number => {
  const pair = end > 1 ? text.codePointAt(end - 2)! : 0;
  return pair > 0xffff ? pair : text.charCodeAt(end - 1);
};

const sizeOf = (code: number): number => (code > 0xffff ? 2 : 1);

/** The text without the blank characters at its ends; null, no value, where it holds no other. */
export const trimmedText = (text: string): string | null => {
  let start = 0;
  while (start < text.length && isBlank(text.codePointAt(start)!))
    start += sizeOf(text.codePointAt(start)!);
  if (start >= text.length) return null;
  let end = text.length;
  while (isBlank(lastCodePoint(text, end))) end -= sizeOf(lastCodePoint(text, end));
  return text.slice(start, end);
};
