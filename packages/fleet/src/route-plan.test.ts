import { describe, expect, it } from "vitest";
import { parseFleetManifest, type FleetManifest } from "./fleet-manifest";
import { candidates, recordFailure, recordSuccess, type FleetHealth } from "./route-plan";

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

const ids = (health: FleetHealth, method: string, now = 0): string[] =>
  candidates(manifest, health, method, now).map((instance) => instance.id);

const failed = (health: FleetHealth, id: string, times: number, now = 0): FleetHealth =>
  Array.from({ length: times }).reduce<FleetHealth>(
    (current) => recordFailure(manifest, current, id, now),
    health,
  );

describe("candidates", () => {
  it("tries every instance in priority order for a read", () => {
    expect(ids({}, "GET")).toEqual(["dreamhost", "home", "vpc"]);
    expect(ids({}, "HEAD")).toEqual(["dreamhost", "home", "vpc"]);
  });

  it("sends a write to the write group only, the first instance's", () => {
    expect(ids({}, "POST")).toEqual(["dreamhost", "home"]);
    expect(ids({}, "DELETE")).toEqual(["dreamhost", "home"]);
  });

  it("keeps trying an instance until it has failed three times in a row", () => {
    expect(ids(failed({}, "dreamhost", 2), "GET")).toEqual(["dreamhost", "home", "vpc"]);
    expect(ids(failed({}, "dreamhost", 3), "GET")).toEqual(["home", "vpc"]);
    expect(ids(failed({}, "dreamhost", 3), "PUT")).toEqual(["home"]);
  });

  it("forgets earlier failures once the instance answers", () => {
    const recovered = recordSuccess(manifest, failed({}, "dreamhost", 2), "dreamhost", 100, 0);
    expect(ids(failed(recovered, "dreamhost", 2), "GET")).toEqual(["dreamhost", "home", "vpc"]);
  });

  it("lets one request try a failed instance again after thirty seconds", () => {
    const out = failed({}, "dreamhost", 3, 1_000);
    expect(ids(out, "GET", 30_999)).toEqual(["home", "vpc"]);
    expect(ids(out, "GET", 31_000)).toEqual(["dreamhost", "home", "vpc"]);
    expect(ids(recordFailure(manifest, out, "dreamhost", 31_000), "GET", 31_001)).toEqual([
      "home",
      "vpc",
    ]);
    expect(ids(recordSuccess(manifest, out, "dreamhost", 100, 31_000), "GET", 31_001)).toEqual([
      "dreamhost",
      "home",
      "vpc",
    ]);
  });

  it("tries everything in order when every instance is out, since a guess beats a refusal", () => {
    const allOut = ["dreamhost", "home", "vpc"].reduce<FleetHealth>(
      (health, id) => failed(health, id, 3),
      {},
    );
    expect(ids(allOut, "GET")).toEqual(["dreamhost", "home", "vpc"]);
    expect(ids(allOut, "POST")).toEqual(["dreamhost", "home"]);
  });

  it("puts an instance that has grown slow behind the fast ones, and back once it is well under", () => {
    const slow = [2000, 2000, 2000, 2000].reduce<FleetHealth>(
      (health, ms) => recordSuccess(manifest, health, "dreamhost", ms, 0),
      {},
    );
    expect(ids(slow, "GET")).toEqual(["home", "vpc", "dreamhost"]);
    // Just under the threshold is not yet recovered: the two thresholds differ so it does not flap.
    const nearly = [1200, 1200, 1200, 1200, 1200, 1200].reduce<FleetHealth>(
      (health, ms) => recordSuccess(manifest, health, "dreamhost", ms, 0),
      slow,
    );
    expect(ids(nearly, "GET")).toEqual(["home", "vpc", "dreamhost"]);
    const recovered = [300, 300, 300, 300, 300, 300].reduce<FleetHealth>(
      (health, ms) => recordSuccess(manifest, health, "dreamhost", ms, 0),
      nearly,
    );
    expect(ids(recovered, "GET")).toEqual(["dreamhost", "home", "vpc"]);
  });

  it("is not moved by one slow answer", () => {
    const once = recordSuccess(
      manifest,
      recordSuccess(manifest, {}, "dreamhost", 200, 0),
      "dreamhost",
      3000,
      0,
    );
    expect(ids(once, "GET")).toEqual(["dreamhost", "home", "vpc"]);
  });

  it("keeps a standby for when nothing else can serve, and a write-only instance out of reads", () => {
    const special = parseFleetManifest({
      project: "sitlab",
      router: { host: "cms.example.com" },
      groups: { a: { database: "mysql" } },
      instances: [
        { id: "spare", runtime: "camis", group: "a", url: "https://s.example.com", standby: true },
        { id: "writer", runtime: "camis", group: "a", url: "https://w.example.com", reads: false },
        { id: "main", runtime: "camis", group: "a", url: "https://m.example.com" },
      ],
    });
    if (!special.ok) throw new Error("manifest");
    const order = (health: FleetHealth, method: string): string[] =>
      candidates(special.manifest, health, method, 0).map((instance) => instance.id);
    expect(order({}, "GET")).toEqual(["main", "spare"]);
    expect(order({}, "POST")).toEqual(["writer", "main", "spare"]);
  });
});
