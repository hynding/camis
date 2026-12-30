import { createHash } from "node:crypto";

/** PostgreSQL keeps 63 characters of an identifier and MySQL refuses one over 64. */
const MAX_IDENTIFIER = 63;

/**
 * A name every database holds: as it is where it fits, else cut short and ended with a hash of the
 * whole, so two long ones stay apart.
 */
export const fitIdentifier = (name: string): string => {
  if (name.length <= MAX_IDENTIFIER) return name;
  const hash = createHash("sha256").update(name).digest("hex").slice(0, 8);
  return `${name.slice(0, MAX_IDENTIFIER - hash.length - 1)}_${hash}`;
};
