// Routes one request across a fleet: tries the planned instances in order and says what it learned
// of their health. The network sits behind `upstream`, so this runs the same in a Worker and a test.
import type { FleetInstance, FleetManifest } from "./fleet-manifest";
import { applyOutcomes, candidates, isRead, type FleetHealth, type Outcome } from "./route-plan";

/** Sends a request to an instance; rejects when no response headers arrive within `timeoutMs`. */
export type Upstream = (request: Request, timeoutMs: number) => Promise<Response>;

export interface RouterDependencies {
  upstream: Upstream;
  /** Epoch milliseconds. */
  now: () => number;
}

export interface Routed {
  response: Response;
  health: FleetHealth;
  /** Each try, in order: what a router that shares its state passes on. */
  outcomes: Outcome[];
  /** Whether an instance went out, came back, or changed between fast and slow. */
  changed: boolean;
}

export const SERVED_BY_HEADER = "x-camis-served-by";

/** An instance that answers one of these is not serving: its host or its database is out. */
const OUTAGE_STATUSES = [502, 503, 504];

const errorResponse = (
  status: number,
  name: string,
  message: string,
  details: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response =>
  new Response(JSON.stringify({ data: null, error: { status, name, message, details } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

const forwarded = (request: Request, instance: FleetInstance, body: Request["body"]): Request => {
  const from = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-host", from.host);
  headers.set("x-forwarded-proto", from.protocol.replace(":", ""));
  return new Request(`${instance.url}${from.pathname}${from.search}`, {
    method: request.method,
    headers,
    body,
    redirect: "manual",
    ...(body === null ? {} : { duplex: "half" }),
  } as RequestInit);
};

const servedBy = (response: Response, instance: FleetInstance): Response => {
  const answer = new Response(response.body, response);
  answer.headers.set(SERVED_BY_HEADER, instance.id);
  return answer;
};

/** What of an instance's health decides where requests go. */
const routing = (manifest: FleetManifest, health: FleetHealth, now: number): string =>
  manifest.instances
    .map(({ id }) => `${id}:${(health[id]?.openUntil ?? 0) > now}:${health[id]?.slow ?? false}`)
    .join(" ");

export const routeRequest = async (
  manifest: FleetManifest,
  health: FleetHealth,
  request: Request,
  { upstream, now }: RouterDependencies,
): Promise<Routed> => {
  const before = routing(manifest, health, now());
  const outcomes: Outcome[] = [];
  const finish = (response: Response): Routed => {
    const learned = applyOutcomes(manifest, health, outcomes, now());
    return {
      response,
      health: learned,
      outcomes,
      changed: routing(manifest, learned, now()) !== before,
    };
  };
  const planned = candidates(manifest, health, request.method, now());

  if (!isRead(request.method)) {
    // A body can be sent once, and a write that failed on the way may have been applied: one try.
    const instance = planned[0]!;
    const started = now();
    try {
      const response = await upstream(
        forwarded(request, instance, request.body),
        instance.timeoutMs,
      );
      outcomes.push(
        OUTAGE_STATUSES.includes(response.status)
          ? { id: instance.id, ok: false }
          : { id: instance.id, ok: true, firstByteMs: now() - started },
      );
      return finish(servedBy(response, instance));
    } catch {
      outcomes.push({ id: instance.id, ok: false });
      return finish(
        errorResponse(
          502,
          "BadGatewayError",
          "The instance did not answer; the write may or may not have been applied, so it was not sent again",
          { instance: instance.id },
        ),
      );
    }
  }

  for (const instance of planned) {
    const started = now();
    try {
      const response = await upstream(forwarded(request, instance, null), instance.timeoutMs);
      if (!OUTAGE_STATUSES.includes(response.status)) {
        outcomes.push({ id: instance.id, ok: true, firstByteMs: now() - started });
        return finish(servedBy(response, instance));
      }
      await response.body?.cancel();
    } catch {
      // Down or too slow to answer: the next instance.
    }
    outcomes.push({ id: instance.id, ok: false });
  }
  return finish(
    errorResponse(
      503,
      "ServiceUnavailableError",
      "No instance of this fleet can serve the request",
      { tried: planned.map(({ id }) => id) },
      { "retry-after": String(manifest.health.openSeconds) },
    ),
  );
};

/** `Upstream` over a `fetch`: the timeout covers the wait for headers, not a long download. */
export const fetchUpstream =
  (fetchImplementation: typeof fetch): Upstream =>
  async (request, timeoutMs) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImplementation(new Request(request, { signal: controller.signal }));
    } finally {
      clearTimeout(timer);
    }
  };
