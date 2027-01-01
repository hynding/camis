import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseHealthReport } from "./health-report";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/health/${name}.json`, import.meta.url), "utf8"));

describe("parseHealthReport", () => {
  it("reads the report anyone may ask for", () => {
    expect(parseHealthReport(fixture("public"))).toEqual({
      ok: true,
      report: {
        fleet: 1,
        instance: "dreamhost",
        group: "a",
        runtime: "camis",
        status: "ok",
        time: "2027-01-01T10:00:00.000Z",
      },
    });
  });

  it("reads the detailed report a fleet token unlocks", () => {
    const parsed = parseHealthReport(fixture("detailed"));
    expect(parsed.ok && parsed.report.detail).toEqual({
      version: "0.3.0",
      database: { client: "mysql", reachable: true, latencyMs: 3 },
      readOnly: false,
      schemaHash: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      secrets: {
        appKey: "5e884898da280471",
        jwtSecret: "2bb80d537b1da3e3",
        adminJwtSecret: null,
        apiTokenSalt: "8d969eef6ecad3c2",
        transferTokenSalt: "3a7bd3e2360a3d29",
      },
    });
  });

  it("reads an instance whose database is out of reach", () => {
    const parsed = parseHealthReport(fixture("degraded"));
    expect(parsed.ok && [parsed.report.status, parsed.report.detail?.database]).toEqual([
      "degraded",
      { client: "mysql", reachable: false, latencyMs: null },
    ]);
  });

  it("says which field of a report it cannot read", () => {
    expect(parseHealthReport({ ...(fixture("public") as object), status: "fine" })).toEqual({
      ok: false,
      problem: "status must be ok or degraded",
    });
    expect(parseHealthReport({ ...(fixture("public") as object), fleet: 2 })).toEqual({
      ok: false,
      problem: "fleet must be 1: this camis reads version 1 of the health report",
    });
    expect(parseHealthReport("<html>")).toEqual({ ok: false, problem: "not a JSON object" });
    expect(
      parseHealthReport({
        ...(fixture("detailed") as object),
        database: { client: "oracle", reachable: true, latencyMs: 1 },
      }),
    ).toEqual({ ok: false, problem: "database.client must be sqlite, mysql or pgsql" });
  });
});
