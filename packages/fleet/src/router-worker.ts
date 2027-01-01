// The Cloudflare Worker router: the fleet's public hostname. `camis fleet router` bundles this file
// with a project's manifest. What it knows of each instance's health lives in one Durable Object,
// so every copy of the Worker and the scheduled probe see the same fleet; each copy keeps that
// state for a few seconds, so a request in the common case costs no extra round trip.
import { writeGroup, type FleetManifest } from "./fleet-manifest";
import { parseHealthReport } from "./health-report";
import { applyOutcomes, type FleetHealth, type Outcome } from "./route-plan";
import { fetchUpstream, routeRequest } from "./route-request";

// The few parts of the Workers runtime this file uses, so the package needs no Workers types.
interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}
interface DurableObjectState {
  storage: DurableObjectStorage;
}
interface DurableObjectStub {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}
interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}
export interface RouterEnvironment {
  FLEET_STATE: DurableObjectNamespace;
  /** Unlocks `/_fleet/router`; unset, the path answers as any other. */
  FLEET_TOKEN?: string;
}

/** How long a copy of the Worker trusts the health it last read. */
const HEALTH_CACHE_MS = 5000;
const STATE_ORIGIN = "https://fleet-state";
const STORAGE_KEY = "health";
export const ROUTER_STATUS_PATH = "/_fleet/router";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

/** The Worker and its Durable Object class for one fleet. */
export const createRouter = (manifest: FleetManifest) => {
  const upstream = fetchUpstream((request) => fetch(request));

  const probe = async (): Promise<Outcome[]> =>
    Promise.all(
      manifest.instances.map(async ({ id, url, timeoutMs }): Promise<Outcome> => {
        const started = Date.now();
        try {
          const response = await upstream(new Request(`${url}${manifest.health.path}`), timeoutMs);
          const report = parseHealthReport(await response.json());
          const serving =
            response.status === 200 &&
            report.ok &&
            report.report.instance === id &&
            report.report.status === "ok";
          return serving ? { id, ok: true, firstByteMs: Date.now() - started } : { id, ok: false };
        } catch {
          return { id, ok: false };
        }
      }),
    );

  class FleetState {
    constructor(private readonly state: DurableObjectState) {}

    private async record(outcomes: readonly Outcome[]): Promise<FleetHealth> {
      const before = (await this.state.storage.get<FleetHealth>(STORAGE_KEY)) ?? {};
      const after = applyOutcomes(manifest, before, outcomes, Date.now());
      await this.state.storage.put(STORAGE_KEY, after);
      return after;
    }

    async fetch(request: Request): Promise<Response> {
      const { pathname } = new URL(request.url);
      if (pathname === "/outcomes")
        return json(await this.record((await request.json()) as Outcome[]));
      if (pathname === "/probe") return json(await this.record(await probe()));
      return json((await this.state.storage.get<FleetHealth>(STORAGE_KEY)) ?? {});
    }
  }

  let cached: { health: FleetHealth; readAt: number } | undefined;

  const shared = (environment: RouterEnvironment): DurableObjectStub =>
    environment.FLEET_STATE.get(environment.FLEET_STATE.idFromName("fleet"));

  const currentHealth = async (environment: RouterEnvironment): Promise<FleetHealth> => {
    const now = Date.now();
    if (cached === undefined || now - cached.readAt > HEALTH_CACHE_MS) {
      const response = await shared(environment).fetch(`${STATE_ORIGIN}/health`);
      cached = { health: (await response.json()) as FleetHealth, readAt: now };
    }
    return cached.health;
  };

  const routerStatus = (health: FleetHealth): Response => {
    const now = Date.now();
    return json({
      project: manifest.project,
      writeGroup: writeGroup(manifest),
      instances: manifest.instances.map(({ id, group }) => ({
        id,
        group,
        state: (health[id]?.openUntil ?? 0) > now ? "out" : "in",
        slow: health[id]?.slow ?? false,
        failures: health[id]?.failures ?? 0,
        latencyMs: health[id]?.latencyMs ?? null,
      })),
    });
  };

  const worker = {
    async fetch(
      request: Request,
      environment: RouterEnvironment,
      context: ExecutionContext,
    ): Promise<Response> {
      const health = await currentHealth(environment);
      const token = environment.FLEET_TOKEN;
      if (
        new URL(request.url).pathname === ROUTER_STATUS_PATH &&
        token !== undefined &&
        token !== "" &&
        request.headers.get("authorization") === `Bearer ${token}`
      ) {
        return routerStatus(health);
      }
      const routed = await routeRequest(manifest, health, request, { upstream, now: Date.now });
      if (cached !== undefined) cached.health = routed.health;
      if (routed.changed || routed.outcomes.some((outcome) => !outcome.ok)) {
        context.waitUntil(
          shared(environment).fetch(`${STATE_ORIGIN}/outcomes`, {
            method: "POST",
            body: JSON.stringify(routed.outcomes),
          }),
        );
      }
      return routed.response;
    },

    async scheduled(
      _event: unknown,
      environment: RouterEnvironment,
      context: ExecutionContext,
    ): Promise<void> {
      context.waitUntil(shared(environment).fetch(`${STATE_ORIGIN}/probe`, { method: "POST" }));
    },
  };

  return { FleetState, worker };
};
