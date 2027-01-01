// `camis fleet status`: ask every instance of a fleet for its health report and say which are up,
// which one serves, and whether the fleet takes writes.
import { writeGroup, type FleetInstance, type FleetManifest } from "./fleet-manifest";
import { parseHealthReport, type HealthReport } from "./health-report";

export interface ProbeRequest {
  url: string;
  /** The fleet token, which unlocks the detailed report. */
  token: string | undefined;
  timeoutMs: number;
}

export type ProbeAnswer =
  | {
      kind: "answered";
      httpStatus: number;
      /** The decoded JSON body, or the text when it is not JSON. */
      body: unknown;
      elapsedMs: number;
      /** When the request left, in epoch milliseconds: with `elapsedMs`, what clock skew is measured from. */
      sentAt: number;
    }
  | { kind: "failed"; reason: string; elapsedMs: number };

/** Fetches one health report; the network lives behind this so the rest is pure. */
export type Probe = (request: ProbeRequest) => Promise<ProbeAnswer>;

export type InstanceState = "up" | "slow" | "degraded" | "down" | "invalid";

export interface InstanceStatus {
  id: string;
  state: InstanceState;
  /** Why it is not simply up. */
  detail: string;
  answer: ProbeAnswer;
  report?: HealthReport;
}

export interface FleetStatus {
  instances: InstanceStatus[];
  /** The instance a read would go to now, if any. */
  serving: string | null;
  writeGroup: string;
  /** Whether an instance of the write group can take a write now. */
  writable: boolean;
}

const judge = (instance: FleetInstance, answer: ProbeAnswer): Omit<InstanceStatus, "id"> => {
  if (answer.kind === "failed") return { state: "down", detail: answer.reason, answer };
  const parsed = parseHealthReport(answer.body);
  if (!parsed.ok) {
    return {
      state: "invalid",
      detail: `HTTP ${answer.httpStatus}, no health report: ${parsed.problem}`,
      answer,
    };
  }
  const { report } = parsed;
  if (
    report.instance !== instance.id ||
    report.group !== instance.group ||
    report.runtime !== instance.runtime
  ) {
    const expected =
      report.instance !== instance.id
        ? `instance "${instance.id}"`
        : report.group !== instance.group
          ? `of group "${instance.group}"`
          : instance.runtime;
    return {
      state: "invalid",
      detail: `answers as instance "${report.instance}" of group "${report.group}" (${report.runtime}), not ${expected}`,
      answer,
      report,
    };
  }
  if (report.status === "degraded") {
    return { state: "degraded", detail: "its database is out of reach", answer, report };
  }
  if (answer.elapsedMs > instance.slowMs) {
    return {
      state: "slow",
      detail: `answered in ${answer.elapsedMs} ms, over its ${instance.slowMs} ms`,
      answer,
      report,
    };
  }
  return { state: "up", detail: "", answer, report };
};

/** The order a read tries instances in: the fast ones, then the slow, a standby last in each. */
const servingOrder = (manifest: FleetManifest, states: Map<string, InstanceState>): string[] => {
  const readers = manifest.instances.filter((instance) => instance.reads);
  const pick = (state: InstanceState, standby: boolean): string[] =>
    readers
      .filter((instance) => instance.standby === standby && states.get(instance.id) === state)
      .map((instance) => instance.id);
  return [...pick("up", false), ...pick("slow", false), ...pick("up", true), ...pick("slow", true)];
};

export const fleetStatus = async (
  manifest: FleetManifest,
  probe: Probe,
  options: { token?: string } = {},
): Promise<FleetStatus> => {
  const instances = await Promise.all(
    manifest.instances.map(async (instance): Promise<InstanceStatus> => {
      const answer = await probe({
        url: `${instance.url}${manifest.health.path}`,
        token: options.token,
        timeoutMs: instance.timeoutMs,
      });
      return { id: instance.id, ...judge(instance, answer) };
    }),
  );
  const states = new Map(instances.map(({ id, state }) => [id, state]));
  const writers = writeGroup(manifest);
  return {
    instances,
    serving: servingOrder(manifest, states)[0] ?? null,
    writeGroup: writers,
    writable: manifest.instances.some(
      (instance) =>
        instance.group === writers && ["up", "slow"].includes(states.get(instance.id) ?? "down"),
    ),
  };
};

const padded = (values: string[]): string[] => {
  const width = Math.max(...values.map((value) => value.length));
  return values.map((value) => value.padEnd(width));
};

/** The lines `camis fleet status` prints. */
export const formatFleetStatus = (manifest: FleetManifest, status: FleetStatus): string[] => {
  const ids = padded(manifest.instances.map((instance) => instance.id));
  const runtimes = padded(manifest.instances.map((instance) => instance.runtime));
  const states = padded(status.instances.map((instance) => instance.state));
  const rows = manifest.instances.map((instance, position) => {
    const { state, detail, answer } = status.instances[position]!;
    const note = state === "up" ? `${answer.elapsedMs} ms` : detail;
    return `  ${position + 1}  ${ids[position]}  ${runtimes[position]}  group ${instance.group}  ${states[position]}  ${note}`;
  });
  return [
    `${manifest.project} — ${manifest.router.host}`,
    ...rows,
    `serving: ${status.serving ?? "nothing: no instance can serve"}`,
    `writes: group ${status.writeGroup}, ${status.writable ? "available" : "unavailable: no instance of the group is up"}`,
  ];
};
