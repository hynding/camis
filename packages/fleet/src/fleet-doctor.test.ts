import { describe, expect, it } from "vitest";
import { parseFleetManifest, type FleetManifest } from "./fleet-manifest";
import { fleetDoctor } from "./fleet-doctor";
import { fleetStatus, type ProbeAnswer } from "./fleet-status";

const parsed = parseFleetManifest({
  project: "sitlab",
  router: { host: "cms.example.com" },
  groups: { a: { database: "mysql" }, b: { database: "pgsql" } },
  instances: [
    { id: "dreamhost", runtime: "camis", group: "a", url: "https://dh.example.com" },
    { id: "home", runtime: "camis", group: "a", url: "https://home.example.com" },
    { id: "vpc", runtime: "strapi", group: "b", url: "https://vpc.example.com" },
  ],
});
if (!parsed.ok) throw new Error(parsed.problems.join("\n"));
const manifest: FleetManifest = parsed.manifest;

const SENT_AT = Date.parse("2027-01-01T10:00:00.000Z");

type Detail = Record<string, unknown>;

const detailed = (instance: string, group: string, runtime: string, over: Detail = {}): Detail => ({
  fleet: 1,
  instance,
  group,
  runtime,
  status: "ok",
  time: "2027-01-01T10:00:00.050Z",
  version: runtime === "camis" ? "0.3.0" : "5.63.0",
  database: { client: group === "a" ? "mysql" : "pgsql", reachable: true, latencyMs: 2 },
  readOnly: false,
  schemaHash: runtime === "camis" ? "aaa" : "bbb",
  secrets: { jwtSecret: "11", apiTokenSalt: "22" },
  ...over,
});

const doctor = async (reports: Record<string, Detail | undefined>) => {
  const status = await fleetStatus(manifest, async ({ url }): Promise<ProbeAnswer> => {
    const body = reports[new URL(url).hostname.split(".")[0]!];
    return body === undefined
      ? { kind: "failed", reason: "timed out", elapsedMs: 4000 }
      : { kind: "answered", httpStatus: 200, body, elapsedMs: 100, sentAt: SENT_AT };
  });
  return fleetDoctor(manifest, status);
};

const healthy = {
  dh: detailed("dreamhost", "a", "camis"),
  home: detailed("home", "a", "camis"),
  vpc: detailed("vpc", "b", "strapi"),
};

describe("fleetDoctor", () => {
  it("finds nothing wrong with a fleet whose instances agree", async () => {
    expect(await doctor(healthy)).toEqual([]);
  });

  it("names an instance that is not up, and why", async () => {
    expect(await doctor({ ...healthy, home: undefined })).toEqual([
      { severity: "error", message: 'instance "home": down: timed out' },
    ]);
  });

  it("names a secret that differs, and between which instances", async () => {
    expect(
      await doctor({
        ...healthy,
        vpc: detailed("vpc", "b", "strapi", { secrets: { jwtSecret: "99", apiTokenSalt: "22" } }),
      }),
    ).toEqual([
      {
        severity: "error",
        message:
          "secret jwtSecret: vpc differs from dreamhost and home, so a token one issues is refused by the other",
      },
    ]);
  });

  it("names a secret an instance has not set", async () => {
    expect(
      await doctor({
        ...healthy,
        home: detailed("home", "a", "camis", { secrets: { jwtSecret: "11", apiTokenSalt: null } }),
      }),
    ).toEqual([{ severity: "error", message: 'instance "home": secret apiTokenSalt is not set' }]);
  });

  it("lets a secret no instance sets be: the project does not use what it guards", async () => {
    const unused = (instance: string, group: string, runtime: string) =>
      detailed(instance, group, runtime, {
        secrets: { jwtSecret: "11", apiTokenSalt: "22", adminJwtSecret: null },
      });
    expect(
      await doctor({
        dh: unused("dreamhost", "a", "camis"),
        home: unused("home", "a", "camis"),
        vpc: unused("vpc", "b", "strapi"),
      }),
    ).toEqual([]);
  });

  it("compares the content model between instances of one runtime only", async () => {
    expect(
      await doctor({ ...healthy, home: detailed("home", "a", "camis", { schemaHash: "zzz" }) }),
    ).toEqual([
      {
        severity: "error",
        message:
          "content model: the camis instances dreamhost and home differ; deploy the same build to both",
      },
    ]);
  });

  it("names an instance on another database than its group's", async () => {
    expect(
      await doctor({
        ...healthy,
        home: detailed("home", "a", "camis", {
          database: { client: "sqlite", reachable: true, latencyMs: 1 },
        }),
      }),
    ).toEqual([
      {
        severity: "error",
        message: 'instance "home": runs on sqlite, but group "a" is declared as mysql',
      },
    ]);
  });

  it("warns of versions that differ within a runtime, a clock that is off and a read-only writer", async () => {
    expect(
      await doctor({
        ...healthy,
        home: detailed("home", "a", "camis", {
          version: "0.2.0",
          time: "2027-01-01T10:00:09.000Z",
          readOnly: true,
        }),
      }),
    ).toEqual([
      {
        severity: "warning",
        message: "versions: the camis instances differ (dreamhost 0.3.0, home 0.2.0)",
      },
      {
        severity: "warning",
        message: 'instance "home": its clock is 9 s off this machine\'s',
      },
      {
        severity: "warning",
        message: 'instance "home": is read-only, though its group takes the writes',
      },
    ]);
  });

  it("warns when an instance gave only the short report, which nothing can be compared from", async () => {
    const { version, database, readOnly, schemaHash, secrets, ...short } = healthy.vpc;
    void [version, database, readOnly, schemaHash, secrets];
    expect(await doctor({ ...healthy, vpc: short })).toEqual([
      {
        severity: "warning",
        message:
          'instance "vpc": gave the short report only; set FLEET_TOKEN here and on the instance to compare it',
      },
    ]);
  });
});
