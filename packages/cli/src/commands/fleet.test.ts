import { describe, expect, it } from "vitest";
import type { Probe, ProbeAnswer } from "@camis/fleet";
import { NOTHING_MIRRORED, type Io } from "../io";
import { fleetCommand } from "./fleet";

const MANIFEST = {
  project: "sitlab",
  router: { host: "cms.example.com" },
  groups: { a: { database: "mysql" }, b: { database: "pgsql" } },
  instances: [
    { id: "dreamhost", runtime: "camis", group: "a", url: "https://dh.example.com" },
    { id: "vpc", runtime: "strapi", group: "b", url: "https://vpc.example.com" },
  ],
};

const harness = (manifest: unknown = MANIFEST) => {
  const lines: string[] = [];
  const written: Record<string, string> = {};
  const io: Io = {
    readFile: (path) =>
      path === "/p/fleet.json"
        ? Promise.resolve(JSON.stringify(manifest))
        : Promise.reject(new Error(`ENOENT: no such file, open '${path}'`)),
    writeFile: (path, content) => {
      written[path] = content;
      return Promise.resolve();
    },
    materialize: () => Promise.resolve(),
    makeDir: () => Promise.resolve(),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    mirror: () => Promise.resolve(NOTHING_MIRRORED),
    exec: () => Promise.resolve(0),
    out: (line) => lines.push(line),
    cwd: "/p",
  };
  return { io, lines, written };
};

const report = (instance: string, group: string, runtime: string, detail = {}): unknown => ({
  fleet: 1,
  instance,
  group,
  runtime,
  status: "ok",
  time: new Date(0).toISOString(),
  ...detail,
});

const detail = (jwtSecret: string) => ({
  version: "1",
  database: { client: "mysql", reachable: true, latencyMs: 1 },
  readOnly: false,
  schemaHash: "h",
  secrets: { jwtSecret },
});

const probeOf =
  (answers: Record<string, unknown>, tokens: (string | undefined)[] = []): Probe =>
  async ({ url, token }): Promise<ProbeAnswer> => {
    tokens.push(token);
    const body = answers[new URL(url).hostname];
    return body === undefined
      ? { kind: "failed", reason: "connection refused", elapsedMs: 2 }
      : { kind: "answered", httpStatus: 200, body, elapsedMs: 80, sentAt: -40 };
  };

const up = {
  "dh.example.com": report("dreamhost", "a", "camis"),
  "vpc.example.com": report("vpc", "b", "strapi"),
};

describe("fleetCommand", () => {
  it("status prints the fleet and exits 0 while it serves and takes writes", async () => {
    const { io, lines } = harness();
    const tokens: (string | undefined)[] = [];
    const code = await fleetCommand("status", "fleet.json", io, {
      probe: probeOf(up, tokens),
      token: "s3cret",
    });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "sitlab — cms.example.com",
      "  1  dreamhost  camis   group a  up  80 ms",
      "  2  vpc        strapi  group b  up  80 ms",
      "serving: dreamhost",
      "writes: group a, available",
    ]);
    expect(tokens).toEqual(["s3cret", "s3cret"]);
  });

  it("status exits 1 when the fleet cannot take writes", async () => {
    const { io, lines } = harness();
    const code = await fleetCommand("status", "fleet.json", io, {
      probe: probeOf({ "vpc.example.com": up["vpc.example.com"] }),
    });
    expect(code).toBe(1);
    expect(lines.at(-1)).toBe("writes: group a, unavailable: no instance of the group is up");
  });

  it("doctor lists errors and warnings and exits 1 on an error", async () => {
    const { io, lines } = harness();
    const code = await fleetCommand("doctor", "fleet.json", io, {
      probe: probeOf({
        "dh.example.com": report("dreamhost", "a", "camis", detail("one")),
        "vpc.example.com": report("vpc", "b", "strapi", {
          ...detail("two"),
          database: { client: "pgsql", reachable: true, latencyMs: 1 },
        }),
      }),
      token: "s3cret",
    });
    expect(code).toBe(1);
    expect(lines).toEqual([
      "✗ secret jwtSecret: vpc differs from dreamhost, so a token one issues is refused by the other",
      "1 error, 0 warnings",
    ]);
  });

  it("doctor exits 0 on warnings alone, and says when there is nothing to fix", async () => {
    const warned = harness();
    expect(await fleetCommand("doctor", "fleet.json", warned.io, { probe: probeOf(up) })).toBe(0);
    expect(warned.lines.at(-1)).toBe("0 errors, 2 warnings");
    expect(warned.lines[0]).toMatch(/^! instance "dreamhost": gave the short report only/);

    const clean = harness();
    const sameSecret = {
      "dh.example.com": report("dreamhost", "a", "camis", detail("one")),
      "vpc.example.com": report("vpc", "b", "strapi", {
        ...detail("one"),
        database: { client: "pgsql", reachable: true, latencyMs: 1 },
      }),
    };
    expect(
      await fleetCommand("doctor", "fleet.json", clean.io, { probe: probeOf(sameSecret) }),
    ).toBe(0);
    expect(clean.lines).toEqual(["✓ nothing to fix: 2 instances agree"]);
  });

  it("router writes the Worker's files and says how to deploy them", async () => {
    const { io, lines, written } = harness();
    const code = await fleetCommand("router", "fleet.json", io, {
      probe: probeOf({}),
      out: "deploy/router",
    });
    expect(code).toBe(0);
    expect(Object.keys(written)).toEqual([
      "/p/deploy/router/wrangler.jsonc",
      "/p/deploy/router/worker.js",
      "/p/deploy/router/fleet.json",
    ]);
    expect(lines).toEqual([
      "✓ wrote the router for cms.example.com to deploy/router (3 files)",
      "  deploy it:  cd deploy/router && npx wrangler deploy",
      "  optional:   npx wrangler secret put FLEET_TOKEN   (unlocks /_fleet/router)",
    ]);
  });

  it("names what is wrong with a manifest, and a manifest it cannot read", async () => {
    const broken = harness({ ...MANIFEST, groups: { a: { database: "oracle" } } });
    expect(await fleetCommand("status", "fleet.json", broken.io, { probe: probeOf(up) })).toBe(1);
    expect(broken.lines).toEqual([
      '✗ group "a": database must be sqlite, mysql or pgsql',
      '✗ instance "dreamhost": group "a" is not declared in groups',
      '✗ instance "vpc": group "b" is not declared in groups',
    ]);

    const missing = harness();
    expect(await fleetCommand("status", "other.json", missing.io, { probe: probeOf(up) })).toBe(1);
    expect(missing.lines).toEqual([
      "✗ cannot read other.json: ENOENT: no such file, open '/p/other.json'",
    ]);
  });

  it("refuses a subcommand it does not have", async () => {
    const { io, lines } = harness();
    expect(await fleetCommand("promote", "fleet.json", io, { probe: probeOf(up) })).toBe(1);
    expect(lines).toEqual(["✗ fleet takes status, doctor or router, not promote"]);
  });
});
