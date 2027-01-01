// `camis fleet doctor`: what must match across a fleet before a request may land on any instance.
import { writeGroup, type FleetManifest } from "./fleet-manifest";
import type { FleetStatus, InstanceStatus } from "./fleet-status";
import type { HealthDetail } from "./health-report";

export interface FleetProblem {
  severity: "error" | "warning";
  message: string;
}

/** A clock further off than this makes "the later change wins" unreliable. */
const CLOCK_SKEW_LIMIT_MS = 2000;

interface Examined {
  id: string;
  status: InstanceStatus;
  detail: HealthDetail;
}

const joined = (ids: string[]): string =>
  ids.length <= 1 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`;

/** The ids holding each distinct value, the largest set first (ties: as the manifest orders them). */
const byValue = <T>(
  examined: Examined[],
  value: (one: Examined) => T | undefined,
): { value: T; ids: string[] }[] => {
  const sets = new Map<T, string[]>();
  for (const one of examined) {
    const held = value(one);
    if (held === undefined) continue;
    sets.set(held, [...(sets.get(held) ?? []), one.id]);
  }
  return [...sets]
    .map(([held, ids]) => ({ value: held, ids }))
    .sort((a, b) => b.ids.length - a.ids.length);
};

const secretProblems = (examined: Examined[]): FleetProblem[] => {
  const problems: FleetProblem[] = [];
  const names = [...new Set(examined.flatMap(({ detail }) => Object.keys(detail.secrets)))];
  // A secret no instance sets is a feature the project does not use; one only some set is a gap.
  const set = names.filter((name) =>
    examined.some(({ detail }) => typeof detail.secrets[name] === "string"),
  );
  for (const { id, detail } of examined) {
    for (const name of set) {
      if (detail.secrets[name] === null) {
        problems.push({
          severity: "error",
          message: `instance "${id}": secret ${name} is not set`,
        });
      }
    }
  }
  for (const name of names) {
    const sets = byValue(examined, ({ detail }) => detail.secrets[name] ?? undefined);
    const [most, ...others] = sets;
    if (most === undefined || others.length === 0) continue;
    problems.push({
      severity: "error",
      message: `secret ${name}: ${joined(others.flatMap(({ ids }) => ids))} differs from ${joined(most.ids)}, so a token one issues is refused by the other`,
    });
  }
  return problems;
};

const clockSkewMs = ({ status }: Examined): number => {
  const { answer, report } = status;
  if (answer.kind !== "answered" || report === undefined) return 0;
  const reported = Date.parse(report.time);
  if (Number.isNaN(reported)) return 0;
  return Math.abs(reported - (answer.sentAt + answer.elapsedMs / 2));
};

export const fleetDoctor = (manifest: FleetManifest, status: FleetStatus): FleetProblem[] => {
  const errors: FleetProblem[] = [];
  const warnings: FleetProblem[] = [];
  const examined: Examined[] = [];

  for (const instance of status.instances) {
    if (instance.state !== "up" && instance.state !== "slow") {
      errors.push({
        severity: "error",
        message: `instance "${instance.id}": ${instance.state}: ${instance.detail}`,
      });
      continue;
    }
    const detail = instance.report?.detail;
    if (detail === undefined) {
      warnings.push({
        severity: "warning",
        message: `instance "${instance.id}": gave the short report only; set FLEET_TOKEN here and on the instance to compare it`,
      });
      continue;
    }
    examined.push({ id: instance.id, status: instance, detail });
  }

  errors.push(...secretProblems(examined));

  const runtimeOf = new Map(manifest.instances.map(({ id, runtime }) => [id, runtime]));
  const groupOf = new Map(manifest.instances.map(({ id, group }) => [id, group]));
  for (const runtime of new Set(runtimeOf.values())) {
    const ofRuntime = examined.filter(({ id }) => runtimeOf.get(id) === runtime);
    if (byValue(ofRuntime, ({ detail }) => detail.schemaHash).length > 1) {
      errors.push({
        severity: "error",
        message: `content model: the ${runtime} instances ${joined(ofRuntime.map(({ id }) => id))} differ; deploy the same build to both`,
      });
    }
    if (byValue(ofRuntime, ({ detail }) => detail.version).length > 1) {
      warnings.push({
        severity: "warning",
        message: `versions: the ${runtime} instances differ (${ofRuntime.map(({ id, detail }) => `${id} ${detail.version}`).join(", ")})`,
      });
    }
  }

  for (const one of examined) {
    const group = groupOf.get(one.id)!;
    const declared = manifest.groups[group]?.database;
    if (declared !== undefined && one.detail.database.client !== declared) {
      errors.push({
        severity: "error",
        message: `instance "${one.id}": runs on ${one.detail.database.client}, but group "${group}" is declared as ${declared}`,
      });
    }
    const skew = clockSkewMs(one);
    if (skew > CLOCK_SKEW_LIMIT_MS) {
      warnings.push({
        severity: "warning",
        message: `instance "${one.id}": its clock is ${Math.round(skew / 1000)} s off this machine's`,
      });
    }
    if (one.detail.readOnly && group === writeGroup(manifest)) {
      warnings.push({
        severity: "warning",
        message: `instance "${one.id}": is read-only, though its group takes the writes`,
      });
    }
  }

  return [...errors, ...warnings];
};
