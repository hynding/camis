import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The fleet's health report (camis fleet status, camis fleet doctor and the fleet's router), version
 * 1: the same JSON a CAMIS app answers at /api/_fleet/health, so one fleet can hold both runtimes.
 * A fleet is every deployed instance of one project, listed in the project's fleet.json.
 *
 * Anyone may ask whether the instance serves: 200 with status ok, or 503 with status degraded when
 * the database is out of reach. The fleet token, as a bearer, adds what doctor compares across
 * instances, with a fingerprint of each secret keyed by the token and never a value.
 */
export type FleetSettings = { instance: string; group: string; token: string };

export type FleetFacts = {
  settings: FleetSettings;
  /** The request's bearer token, if it sent one. */
  bearer: string | undefined;
  now: () => Date;
  /** A monotonic clock in milliseconds, which times the database. */
  clock: () => number;
  database: { client: string; ping: () => Promise<unknown> };
  /** Strapi's version. */
  version: string;
  /** Every content type and component by uid, as Strapi loaded them. */
  contentModel: Record<string, unknown>;
  /** The secrets that must match across a fleet, by the report's names. */
  secrets: Record<string, string | undefined>;
};

export type FleetHealthAnswer = { status: 200 | 503; body: Record<string, unknown> };

const REPORT_VERSION = 1;

const CLIENTS: Record<string, string> = {
  sqlite: 'sqlite',
  'better-sqlite3': 'sqlite',
  sqlite3: 'sqlite',
  mysql: 'mysql',
  mysql2: 'mysql',
  mariadb: 'mysql',
  postgres: 'pgsql',
  postgresql: 'pgsql',
  pg: 'pgsql',
};

/** JSON with every object's keys in order, so one model always hashes to one value. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
};

const same = (a: string, b: string): boolean => {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
};

/** How long the database took to answer, in whole milliseconds; null when it did not. */
const databaseLatency = async ({ database, clock }: FleetFacts): Promise<number | null> => {
  const started = clock();
  try {
    await database.ping();
  } catch {
    return null;
  }
  return Math.round(clock() - started);
};

/** The answer to a request for the health report; undefined for a project that is in no fleet. */
export const fleetHealth = async (facts: FleetFacts): Promise<FleetHealthAnswer | undefined> => {
  const { instance, group, token } = facts.settings;
  if (instance === '' || group === '') return undefined;
  const latency = await databaseLatency(facts);
  const body: Record<string, unknown> = {
    fleet: REPORT_VERSION,
    instance,
    group,
    runtime: 'strapi',
    status: latency === null ? 'degraded' : 'ok',
    time: facts.now().toISOString(),
  };
  if (token !== '' && facts.bearer !== undefined && same(token, facts.bearer)) {
    Object.assign(body, {
      version: facts.version,
      database: {
        client: CLIENTS[facts.database.client] ?? facts.database.client,
        reachable: latency !== null,
        latencyMs: latency,
      },
      readOnly: false,
      schemaHash: createHash('sha256')
        .update(JSON.stringify(canonical(facts.contentModel)))
        .digest('hex'),
      secrets: Object.fromEntries(
        Object.entries(facts.secrets).map(([name, secret]) => [
          name,
          secret === undefined || secret === ''
            ? null
            : createHmac('sha256', token).update(secret).digest('hex').slice(0, 16),
        ]),
      ),
    });
  }
  return { status: latency === null ? 503 : 200, body };
};
