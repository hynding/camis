// Which instances a request tries, and in which order. Pure: the router hands in what it knows of
// each instance's health and the time, and gets the order back, so the Worker and any other router
// share one rule.
import { writeGroup, type FleetInstance, type FleetManifest } from "./fleet-manifest";

export interface InstanceHealth {
  /** Failures in a row; an answer clears it. */
  failures: number;
  /** Epoch milliseconds until which the instance is out; 0 when it is in. */
  openUntil: number;
  /** The usual time to first byte: a moving average that leans on the recent answers. */
  latencyMs: number | null;
  /** How many answers the average rests on, up to the number it needs to be trusted. */
  samples: number;
  slow: boolean;
}

/** What the router knows of each instance, by id; an instance it has never tried is absent. */
export type FleetHealth = Record<string, InstanceHealth>;

const UNKNOWN: InstanceHealth = {
  failures: 0,
  openUntil: 0,
  latencyMs: null,
  samples: 0,
  slow: false,
};

/** The weight of the newest answer in the moving average. */
const LATENCY_WEIGHT = 0.3;
/** One slow answer is noise: the average counts from this many on. */
const TRUSTED_SAMPLES = 3;
/** A slow instance is fast again only well under its threshold, so it does not flap. */
const RECOVERY_FACTOR = 0.7;

const READ_METHODS = ["GET", "HEAD", "OPTIONS"];

export const isRead = (method: string): boolean => READ_METHODS.includes(method.toUpperCase());

const healthOf = (health: FleetHealth, id: string): InstanceHealth => health[id] ?? UNKNOWN;

/** In: never failed enough to be taken out, or out long enough to be tried again. */
const isIn = (one: InstanceHealth, now: number): boolean => one.openUntil <= now;

/**
 * The instances to try, first to last. A read may go to any instance; a write goes to the write
 * group only. Fast before slow, a standby after both, and when everything is out, everything in
 * priority order: a guess beats a refusal.
 */
export const candidates = (
  manifest: FleetManifest,
  health: FleetHealth,
  method: string,
  now: number,
): FleetInstance[] => {
  const group = writeGroup(manifest);
  const eligible = manifest.instances.filter((instance) =>
    isRead(method) ? instance.reads : instance.group === group,
  );
  const tier = (slow: boolean, standby: boolean): FleetInstance[] =>
    eligible.filter((instance) => {
      const one = healthOf(health, instance.id);
      return isIn(one, now) && one.slow === slow && instance.standby === standby;
    });
  const ordered = [
    ...tier(false, false),
    ...tier(true, false),
    ...tier(false, true),
    ...tier(true, true),
  ];
  return ordered.length > 0
    ? ordered
    : [
        ...eligible.filter((instance) => !instance.standby),
        ...eligible.filter((instance) => instance.standby),
      ];
};

const instanceOf = (manifest: FleetManifest, id: string): FleetInstance | undefined =>
  manifest.instances.find((instance) => instance.id === id);

/** An instance answered, its headers arriving after `firstByteMs`. */
export const recordSuccess = (
  manifest: FleetManifest,
  health: FleetHealth,
  id: string,
  firstByteMs: number,
): FleetHealth => {
  const instance = instanceOf(manifest, id);
  if (instance === undefined) return health;
  const before = healthOf(health, id);
  const latencyMs =
    before.latencyMs === null
      ? firstByteMs
      : LATENCY_WEIGHT * firstByteMs + (1 - LATENCY_WEIGHT) * before.latencyMs;
  const samples = Math.min(before.samples + 1, TRUSTED_SAMPLES);
  const threshold = before.slow ? instance.slowMs * RECOVERY_FACTOR : instance.slowMs;
  return {
    ...health,
    [id]: {
      failures: 0,
      openUntil: 0,
      latencyMs,
      samples,
      slow: samples >= TRUSTED_SAMPLES && latencyMs > threshold,
    },
  };
};

/** An instance timed out, refused the connection or answered 502, 503 or 504. */
export const recordFailure = (
  manifest: FleetManifest,
  health: FleetHealth,
  id: string,
  now: number,
): FleetHealth => {
  if (instanceOf(manifest, id) === undefined) return health;
  const before = healthOf(health, id);
  const failures = before.failures + 1;
  return {
    ...health,
    [id]: {
      ...before,
      failures,
      openUntil:
        failures >= manifest.health.failureThreshold
          ? now + manifest.health.openSeconds * 1000
          : before.openUntil,
    },
  };
};

/** What one try of an instance came to. */
export type Outcome = { id: string; ok: true; firstByteMs: number } | { id: string; ok: false };

/** The health after these tries, in order: how a router that shares its state replays them. */
export const applyOutcomes = (
  manifest: FleetManifest,
  health: FleetHealth,
  outcomes: readonly Outcome[],
  now: number,
): FleetHealth =>
  outcomes.reduce(
    (current, outcome) =>
      outcome.ok
        ? recordSuccess(manifest, current, outcome.id, outcome.firstByteMs)
        : recordFailure(manifest, current, outcome.id, now),
    health,
  );
