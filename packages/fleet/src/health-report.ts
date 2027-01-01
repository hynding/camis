// The health report: what every runtime answers at the fleet's health path, version 1. Anyone may
// ask for the short form; the fleet token unlocks the detail `camis fleet doctor` compares.
import { DATABASES, RUNTIMES, type Database, type Runtime } from "./fleet-manifest";

export const HEALTH_REPORT_VERSION = 1;

export interface HealthDetail {
  /** The runtime's own version. */
  version: string;
  database: { client: Database; reachable: boolean; latencyMs: number | null };
  readOnly: boolean;
  /** A hash of the content model; comparable between instances of one runtime. */
  schemaHash: string;
  /** A keyed fingerprint of each secret that must match across the fleet; null when unset. */
  secrets: Record<string, string | null>;
}

export interface HealthReport {
  fleet: typeof HEALTH_REPORT_VERSION;
  instance: string;
  group: string;
  runtime: Runtime;
  /** `degraded`: the instance answers but cannot serve, its database being out of reach. */
  status: "ok" | "degraded";
  time: string;
  detail?: HealthDetail;
}

export type ParsedHealthReport =
  | { ok: true; report: HealthReport }
  | { ok: false; problem: string };

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const listed = (values: readonly string[]): string =>
  `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`;

class Unreadable extends Error {}

const text = (fields: Fields, key: string, label = key): string => {
  const value = fields[key];
  if (typeof value === "string" && value !== "") return value;
  throw new Unreadable(`${label} must be a non-empty string`);
};

const oneOf = <T extends string>(
  fields: Fields,
  key: string,
  values: readonly T[],
  label = key,
): T => {
  const value = fields[key];
  if (typeof value === "string" && (values as readonly string[]).includes(value)) return value as T;
  throw new Unreadable(`${label} must be ${listed(values)}`);
};

const flag = (fields: Fields, key: string, label = key): boolean => {
  const value = fields[key];
  if (typeof value === "boolean") return value;
  throw new Unreadable(`${label} must be true or false`);
};

const readDetail = (fields: Fields): HealthDetail => {
  const database = fields.database;
  if (!isObject(database)) throw new Unreadable("database must be an object");
  const latency = database.latencyMs;
  if (latency !== null && typeof latency !== "number") {
    throw new Unreadable("database.latencyMs must be a number or null");
  }
  const secrets = fields.secrets;
  if (!isObject(secrets)) throw new Unreadable("secrets must be an object");
  const fingerprints: Record<string, string | null> = {};
  for (const [name, fingerprint] of Object.entries(secrets)) {
    if (fingerprint !== null && typeof fingerprint !== "string") {
      throw new Unreadable(`secrets.${name} must be a fingerprint or null`);
    }
    fingerprints[name] = fingerprint;
  }
  return {
    version: text(fields, "version"),
    database: {
      client: oneOf(database, "client", DATABASES, "database.client"),
      reachable: flag(database, "reachable", "database.reachable"),
      latencyMs: latency,
    },
    readOnly: flag(fields, "readOnly"),
    schemaHash: text(fields, "schemaHash"),
    secrets: fingerprints,
  };
};

/** Reads what an instance answered at the health path, or says which field is wrong. */
export const parseHealthReport = (body: unknown): ParsedHealthReport => {
  if (!isObject(body)) return { ok: false, problem: "not a JSON object" };
  try {
    if (body.fleet !== HEALTH_REPORT_VERSION) {
      throw new Unreadable(
        `fleet must be ${HEALTH_REPORT_VERSION}: this camis reads version ${HEALTH_REPORT_VERSION} of the health report`,
      );
    }
    const report: HealthReport = {
      fleet: HEALTH_REPORT_VERSION,
      instance: text(body, "instance"),
      group: text(body, "group"),
      runtime: oneOf(body, "runtime", RUNTIMES),
      status: oneOf(body, "status", ["ok", "degraded"] as const),
      time: text(body, "time"),
    };
    return {
      ok: true,
      report: "version" in body ? { ...report, detail: readDetail(body) } : report,
    };
  } catch (error) {
    if (error instanceof Unreadable) return { ok: false, problem: error.message };
    throw error;
  }
};
