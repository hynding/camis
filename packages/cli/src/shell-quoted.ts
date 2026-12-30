/**
 * A value as one word of a shell command. Bare when it can be, and never in single quotes: phpdotenv
 * reads a value holding those in ways a shell would not.
 */
export const shellQuoted = (value: string): string =>
  /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `"${value.replace(/["$`\\]/g, "\\$&")}"`;
