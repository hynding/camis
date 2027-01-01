import { describe, expect, it } from "vitest";
import { parseFleetManifest, type FleetManifest } from "./fleet-manifest";
import { fleetStatus, formatFleetStatus, type Probe, type ProbeAnswer } from "./fleet-status";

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

const report = (instance: string, group: string, runtime: string, status = "ok"): unknown => ({
  fleet: 1,
  instance,
  group,
  runtime,
  status,
  time: "2027-01-01T10:00:00.000Z",
});

const answered = (body: unknown, elapsedMs = 120, httpStatus = 200): ProbeAnswer => ({
  kind: "answered",
  httpStatus,
  body,
  elapsedMs,
  sentAt: 0,
});

const probeOf =
  (answers: Record<string, ProbeAnswer>): Probe =>
  async (request) =>
    answers[request.url] ?? { kind: "failed", reason: "connection refused", elapsedMs: 5 };

const HEALTH = "/api/_fleet/health";

describe("fleetStatus", () => {
  it("asks every instance for its health report, with the fleet token when there is one", async () => {
    const asked: { url: string; token: string | undefined; timeoutMs: number }[] = [];
    await fleetStatus(
      manifest,
      async (request) => {
        asked.push(request);
        return { kind: "failed", reason: "timed out", elapsedMs: 4000 };
      },
      { token: "s3cret" },
    );
    expect(asked).toEqual([
      { url: `https://dh.example.com${HEALTH}`, token: "s3cret", timeoutMs: 4000 },
      { url: `https://home.example.com${HEALTH}`, token: "s3cret", timeoutMs: 4000 },
      { url: `https://vpc.example.com${HEALTH}`, token: "s3cret", timeoutMs: 4000 },
    ]);
  });

  it("tells up from slow, degraded, down and an instance that answers as another", async () => {
    const status = await fleetStatus(
      manifest,
      probeOf({
        [`https://dh.example.com${HEALTH}`]: answered(
          report("dreamhost", "a", "camis", "degraded"),
          90,
          503,
        ),
        [`https://home.example.com${HEALTH}`]: answered(report("home", "a", "strapi"), 2200),
        [`https://vpc.example.com${HEALTH}`]: answered(report("vpc", "a", "strapi")),
      }),
    );
    expect(status.instances.map(({ id, state, detail }) => ({ id, state, detail }))).toEqual([
      { id: "dreamhost", state: "degraded", detail: "its database is out of reach" },
      { id: "home", state: "slow", detail: "answered in 2200 ms, over its 1500 ms" },
      {
        id: "vpc",
        state: "invalid",
        detail: 'answers as instance "vpc" of group "a" (strapi), not of group "b"',
      },
    ]);
    expect(status.serving).toBe("home");
    expect(status.writeGroup).toBe("a");
    expect(status.writable).toBe(true);
  });

  it("serves from the first instance that is up, and a standby only when nothing else is", async () => {
    const standby = parseFleetManifest({
      project: "sitlab",
      router: { host: "cms.example.com" },
      groups: { a: { database: "mysql" } },
      instances: [
        { id: "spare", runtime: "camis", group: "a", url: "https://s.example.com", standby: true },
        { id: "main", runtime: "camis", group: "a", url: "https://m.example.com" },
      ],
    });
    if (!standby.ok) throw new Error("manifest");
    const spare = { [`https://s.example.com${HEALTH}`]: answered(report("spare", "a", "camis")) };
    const main = { [`https://m.example.com${HEALTH}`]: answered(report("main", "a", "camis")) };
    expect((await fleetStatus(standby.manifest, probeOf({ ...spare, ...main }))).serving).toBe(
      "main",
    );
    expect((await fleetStatus(standby.manifest, probeOf(spare))).serving).toBe("spare");
  });

  it("is not writable, and serves nothing, when the write group is down", async () => {
    const status = await fleetStatus(
      manifest,
      probeOf({ [`https://vpc.example.com${HEALTH}`]: answered(report("vpc", "b", "strapi")) }),
    );
    expect([status.serving, status.writable]).toEqual(["vpc", false]);
    expect(status.instances[0]).toMatchObject({ state: "down", detail: "connection refused" });
  });

  it("calls an answer that is no health report invalid", async () => {
    const status = await fleetStatus(
      manifest,
      probeOf({ [`https://dh.example.com${HEALTH}`]: answered("<html>", 80, 404) }),
    );
    expect(status.instances[0]).toMatchObject({
      state: "invalid",
      detail: "HTTP 404, no health report: not a JSON object",
    });
  });

  it("prints one line an instance, then who serves and whether the fleet takes writes", async () => {
    const status = await fleetStatus(
      manifest,
      probeOf({
        [`https://dh.example.com${HEALTH}`]: answered(report("dreamhost", "a", "camis")),
        [`https://vpc.example.com${HEALTH}`]: answered(report("vpc", "b", "strapi"), 300),
      }),
    );
    expect(formatFleetStatus(manifest, status)).toEqual([
      "sitlab — cms.example.com",
      "  1  dreamhost  camis   group a  up    120 ms",
      "  2  home       strapi  group a  down  connection refused",
      "  3  vpc        strapi  group b  up    300 ms",
      "serving: dreamhost",
      "writes: group a, available",
    ]);
  });
});
