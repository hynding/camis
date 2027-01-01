import { describe, expect, it } from "vitest";
import { parseFleetManifest } from "./fleet-manifest";

const example = {
  project: "sitlab",
  router: { host: "cms.example.com" },
  groups: { a: { database: "mysql" }, b: { database: "pgsql" } },
  instances: [
    { id: "dreamhost", runtime: "camis", group: "a", url: "https://dh.example.com" },
    {
      id: "home",
      runtime: "strapi",
      group: "a",
      url: "https://home.example.com",
      timeoutMs: 3000,
      slowMs: 1200,
    },
    { id: "vpc", runtime: "strapi", group: "b", url: "https://vpc.example.com", standby: true },
  ],
};

const oneGroup = { ...example, groups: { a: { database: "mysql" } } };

const problems = (input: unknown): string[] => {
  const parsed = parseFleetManifest(input);
  return parsed.ok ? [] : parsed.problems;
};

describe("parseFleetManifest", () => {
  it("fills the defaults and keeps the instances in priority order", () => {
    const parsed = parseFleetManifest(example);
    expect(parsed).toEqual({
      ok: true,
      manifest: {
        project: "sitlab",
        router: { kind: "cloudflare-worker", host: "cms.example.com" },
        health: {
          path: "/api/_fleet/health",
          probeSeconds: 60,
          failureThreshold: 3,
          openSeconds: 30,
        },
        groups: { a: { database: "mysql" }, b: { database: "pgsql" } },
        instances: [
          {
            id: "dreamhost",
            runtime: "camis",
            group: "a",
            url: "https://dh.example.com",
            timeoutMs: 4000,
            slowMs: 1500,
            reads: true,
            standby: false,
          },
          {
            id: "home",
            runtime: "strapi",
            group: "a",
            url: "https://home.example.com",
            timeoutMs: 3000,
            slowMs: 1200,
            reads: true,
            standby: false,
          },
          {
            id: "vpc",
            runtime: "strapi",
            group: "b",
            url: "https://vpc.example.com",
            timeoutMs: 4000,
            slowMs: 1500,
            reads: true,
            standby: true,
          },
        ],
      },
    });
  });

  it("names the instance and the field of a value it cannot take", () => {
    expect(
      problems({
        ...oneGroup,
        instances: [{ ...example.instances[0], runtime: "wordpress", timeoutMs: 0 }],
      }),
    ).toEqual([
      'instance "dreamhost": runtime must be camis, strapi or strapi-php',
      'instance "dreamhost": timeoutMs must be a whole number of at least 1',
    ]);
  });

  it("refuses a key it does not know, so a misspelt option is not silently ignored", () => {
    expect(problems({ ...example, writes: { mode: "follow" } })).toEqual([
      'fleet manifest: unknown key "writes"',
    ]);
    expect(problems({ ...oneGroup, instances: [{ ...example.instances[0], timeout: 5 }] })).toEqual(
      ['instance "dreamhost": unknown key "timeout"'],
    );
  });

  it("refuses two instances with one id", () => {
    expect(
      problems({ ...example, instances: [example.instances[0], example.instances[0]] }),
    ).toContain('instance "dreamhost": the id is used by 2 instances');
  });

  it("refuses an instance in a group the manifest does not declare, and a group with no instance", () => {
    expect(problems({ ...example, instances: [{ ...example.instances[0], group: "c" }] })).toEqual([
      'instance "dreamhost": group "c" is not declared in groups',
      'group "a": no instance is in it',
      'group "b": no instance is in it',
    ]);
  });

  it("refuses a slow threshold that the timeout would always beat", () => {
    expect(
      problems({
        ...example,
        instances: [{ ...example.instances[0], timeoutMs: 1000, slowMs: 1000 }],
      }),
    ).toContain('instance "dreamhost": slowMs (1000) must be under timeoutMs (1000)');
  });

  it("refuses plain http except on this machine, and a url with a path", () => {
    const withUrl = (url: string): string[] =>
      problems({ ...example, instances: [{ ...example.instances[0], url }] });
    expect(withUrl("http://dh.example.com")).toContain(
      'instance "dreamhost": url must be https (http only for localhost and 127.0.0.1)',
    );
    expect(withUrl("http://127.0.0.1:8000")).not.toContain(
      'instance "dreamhost": url must be https (http only for localhost and 127.0.0.1)',
    );
    expect(withUrl("https://dh.example.com/cms")).toContain(
      'instance "dreamhost": url must be an origin with no path, query or fragment',
    );
  });

  it("refuses a fleet no instance of which serves reads", () => {
    expect(
      problems({
        ...example,
        groups: { a: { database: "mysql" } },
        instances: [{ ...example.instances[0], reads: false }],
      }),
    ).toEqual(["fleet manifest: no instance serves reads"]);
  });

  it("refuses what is not an object at all", () => {
    expect(problems([])).toEqual(["fleet manifest: must be an object"]);
  });
});
