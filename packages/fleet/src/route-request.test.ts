import { describe, expect, it } from "vitest";
import { parseFleetManifest, type FleetManifest } from "./fleet-manifest";
import { routeRequest, type Upstream } from "./route-request";
import type { FleetHealth } from "./route-plan";

const parsed = parseFleetManifest({
  project: "sitlab",
  router: { host: "cms.example.com" },
  groups: { a: { database: "mysql" }, b: { database: "pgsql" } },
  instances: [
    { id: "dreamhost", runtime: "camis", group: "a", url: "https://dh.example.com" },
    { id: "home", runtime: "strapi", group: "a", url: "https://home.example.com" },
    { id: "vpc", runtime: "strapi", group: "b", url: "https://vpc.example.com" },
  ],
});
if (!parsed.ok) throw new Error(parsed.problems.join("\n"));
const manifest: FleetManifest = parsed.manifest;

type Behaviour = "ok" | "down" | "hang" | number;

/** A fleet whose instances behave as told; records what each was sent. */
const fleet = (behaviour: Record<string, Behaviour>, clock = { now: 0 }) => {
  const sent: { host: string; method: string; path: string; headers: Headers; body: string }[] = [];
  const upstream: Upstream = async (request, timeoutMs) => {
    const url = new URL(request.url);
    const how = behaviour[url.hostname] ?? "ok";
    sent.push({
      host: url.hostname,
      method: request.method,
      path: url.pathname + url.search,
      headers: request.headers,
      body: request.body === null ? "" : await request.text(),
    });
    if (how === "down") throw new Error("connection refused");
    if (how === "hang") {
      clock.now += timeoutMs;
      throw new Error("timed out");
    }
    clock.now += 40;
    return new Response(`from ${url.hostname}`, {
      status: how === "ok" ? 200 : how,
      headers: { "content-type": "text/plain" },
    });
  };
  const route = (request: Request, health: FleetHealth = {}) =>
    routeRequest(manifest, health, request, { upstream, now: () => clock.now });
  return { route, sent };
};

const get = (path = "/api/articles?sort=title"): Request =>
  new Request(`https://cms.example.com${path}`, { headers: { accept: "application/json" } });

const post = (): Request =>
  new Request("https://cms.example.com/api/articles", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"data":{"title":"x"}}',
  });

describe("routeRequest", () => {
  it("passes a request to the first instance, path, query and headers as sent", async () => {
    const { route, sent } = fleet({});
    const { response } = await route(get());
    expect([response.status, await response.text()]).toEqual([200, "from dh.example.com"]);
    expect(response.headers.get("x-camis-served-by")).toBe("dreamhost");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ host: "dh.example.com", path: "/api/articles?sort=title" });
    expect(sent[0]!.headers.get("accept")).toBe("application/json");
    expect(sent[0]!.headers.get("x-forwarded-host")).toBe("cms.example.com");
    expect(sent[0]!.headers.get("x-forwarded-proto")).toBe("https");
  });

  it("moves a read to the next instance when one is down, hangs or answers 502, 503 or 504", async () => {
    for (const how of ["down", "hang", 502, 503, 504] as const) {
      const { route, sent } = fleet({ "dh.example.com": how });
      const { response, health, outcomes } = await route(get());
      expect(outcomes).toEqual([
        { id: "dreamhost", ok: false },
        { id: "home", ok: true, firstByteMs: 40 },
      ]);
      expect(await response.text()).toBe("from home.example.com");
      expect(response.headers.get("x-camis-served-by")).toBe("home");
      expect(sent.map(({ host }) => host)).toEqual(["dh.example.com", "home.example.com"]);
      expect(health.dreamhost?.failures).toBe(1);
      expect(health.home?.failures).toBe(0);
    }
  });

  it("gives an instance's own error back: a 500 or a 404 is an answer, not an outage", async () => {
    for (const code of [404, 500]) {
      const { route, sent } = fleet({ "dh.example.com": code });
      const { response, health } = await route(get());
      expect(response.status).toBe(code);
      expect(sent).toHaveLength(1);
      expect(health.dreamhost?.failures).toBe(0);
    }
  });

  it("answers 503 in Strapi's error shape when no instance can serve a read", async () => {
    const { route } = fleet({
      "dh.example.com": "down",
      "home.example.com": "hang",
      "vpc.example.com": 503,
    });
    const { response } = await route(get());
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(await response.json()).toEqual({
      data: null,
      error: {
        status: 503,
        name: "ServiceUnavailableError",
        message: "No instance of this fleet can serve the request",
        details: { tried: ["dreamhost", "home", "vpc"] },
      },
    });
  });

  it("sends a write to the write group, body and all", async () => {
    const { route, sent } = fleet({});
    const { response } = await route(post());
    expect(response.headers.get("x-camis-served-by")).toBe("dreamhost");
    expect(sent).toEqual([
      expect.objectContaining({
        host: "dh.example.com",
        method: "POST",
        body: '{"data":{"title":"x"}}',
      }),
    ]);
  });

  it("never sends a write twice: a write that failed on the way may have been applied", async () => {
    const { route, sent } = fleet({ "dh.example.com": "hang" });
    const { response, health } = await route(post());
    expect(sent.map(({ host }) => host)).toEqual(["dh.example.com"]);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      data: null,
      error: {
        status: 502,
        name: "BadGatewayError",
        message:
          "The instance did not answer; the write may or may not have been applied, so it was not sent again",
        details: { instance: "dreamhost" },
      },
    });
    expect(health.dreamhost?.failures).toBe(1);
  });

  it("sends a write to the next instance of the write group once the first is known to be out", async () => {
    const { route, sent } = fleet({ "dh.example.com": "down" });
    let health: FleetHealth = {};
    for (let attempt = 0; attempt < 3; attempt += 1) ({ health } = await route(get(), health));
    sent.length = 0;
    const { response } = await route(post(), health);
    expect(sent.map(({ host }) => host)).toEqual(["home.example.com"]);
    expect(response.headers.get("x-camis-served-by")).toBe("home");
  });

  it("gives a write group instance.s own 503 back to a write", async () => {
    const { route } = fleet({ "dh.example.com": 503 });
    const { response } = await route(post());
    expect(response.status).toBe(503);
    expect(response.headers.get("x-camis-served-by")).toBe("dreamhost");
  });

  it("measures an instance by the time its headers took", async () => {
    const { route } = fleet({});
    const { health } = await route(get());
    expect(health.dreamhost).toMatchObject({ latencyMs: 40, failures: 0 });
  });

  it("says whether what it learned changes where requests go, so the router saves only then", async () => {
    const { route } = fleet({ "dh.example.com": "down" });
    let health: FleetHealth = {};
    const changes: boolean[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const routed = await route(get(), health);
      health = routed.health;
      changes.push(routed.changed);
    }
    // Two failures change nothing yet; the third takes the instance out; then it is not tried.
    expect(changes).toEqual([false, false, true, false]);
  });
});
