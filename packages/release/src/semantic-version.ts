const SEMANTIC_VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

/** The major of a MAJOR.MINOR.PATCH[-PRERELEASE] version, or undefined when it is not one. */
export function semanticMajor(version: string): number | undefined {
  const match = SEMANTIC_VERSION.exec(version);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** The major a range such as `^5.0.0`, `>=5.2` or `5.x` starts from. */
export function rangeMajor(range: string): number | undefined {
  const match = /(\d+)/.exec(range);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}
