import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { strapiAdapter } from "./generate";
import { CONTENT_API_THROTTLE_GAP, SECURITY_HEADERS_GAP } from "./http-security";
import { blog } from "./__fixtures__/blog";
import { ownershipBundle } from "./__fixtures__/ownership";

// The Filament target's Strapi API style sends its own response headers, can refuse plain http and
// throttles the content API, each set by a CAMIS_* variable (issue #142). A Strapi project answers
// with strapi::security's headers and throttles no content route, so the report says so.
describe("response headers and the content API throttle on Strapi", () => {
  const features = (bundle: Parameters<typeof strapiAdapter.generate>[0]) =>
    strapiAdapter.generate(bundle, { projectName: "blog" }).gaps.gaps.map((g) => g.feature);

  it("are reported once each, as downgrades, with and without roles", () => {
    for (const bundle of [{ document: blog, roles: [] }, ownershipBundle]) {
      const reported = features(bundle);
      expect(reported.filter((f) => f === "securityHeaders")).toHaveLength(1);
      expect(reported.filter((f) => f === "contentApiThrottle")).toHaveLength(1);
    }
    expect(SECURITY_HEADERS_GAP.severity).toBe("downgrade");
    expect(CONTENT_API_THROTTLE_GAP.severity).toBe("downgrade");
  });

  // config/middlewares sets strapi::security from the variables it can honour; the rest are named.
  it("name the variables that have no counterpart, and only those", () => {
    const missing =
      SECURITY_HEADERS_GAP.message.split(";").find((part) => part.includes("no counterpart")) ?? "";
    for (const name of [
      "CAMIS_PERMISSIONS_POLICY",
      "CAMIS_CONTENT_SECURITY_POLICY",
      "CAMIS_PAGE_CONTENT_SECURITY_POLICY",
      "CAMIS_FORCE_HTTPS",
    ])
      expect(missing).toContain(name);
    for (const honoured of [
      "CAMIS_X_FRAME_OPTIONS",
      "CAMIS_X_CONTENT_TYPE_OPTIONS",
      "CAMIS_REFERRER_POLICY",
      "CAMIS_HSTS_MAX_AGE",
    ]) {
      expect(missing).not.toContain(honoured);
      expect(SECURITY_HEADERS_GAP.message).toContain(honoured);
    }
    expect(SECURITY_HEADERS_GAP.message).toContain("strapi::security");
    expect(CONTENT_API_THROTTLE_GAP.message).toContain("CAMIS_REST_THROTTLE_PER_MINUTE");
  });
});

type Middleware = string | { name: string; config: Record<string, unknown> };
type StrapiEnv = ((name: string, fallback?: string) => string | undefined) & {
  int: (name: string, fallback?: number) => number | undefined;
  bool: (name: string, fallback?: boolean) => boolean | undefined;
};

/** Strapi's env helper over the variables given: a variable set, even to "", wins over the default. */
const strapiEnv = (vars: Record<string, string>): StrapiEnv => {
  const read = (name: string, fallback?: string) => (name in vars ? vars[name] : fallback);
  return Object.assign(read, {
    int: (name: string, fallback?: number) => (name in vars ? parseInt(vars[name]!, 10) : fallback),
    bool: (name: string, fallback?: boolean) => (name in vars ? vars[name] === "true" : fallback),
  });
};

// strapi::security is koa-helmet over Strapi's defaults (lodash defaultsDeep: a value set here
// wins); the same CAMIS_* variables the Filament target reads set its headers.
describe("config/middlewares.ts on Strapi", () => {
  const dir = mkdtempSync(join(tmpdir(), "camis-strapi-middlewares-"));
  const path = join(dir, "middlewares.ts");
  const source = strapiAdapter
    .generate({ document: blog, roles: [] }, { projectName: "blog" })
    .files.find((f) => f.path === "config/middlewares.ts")!.content;
  writeFileSync(path, source);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const evaluate = async (vars: Record<string, string>): Promise<Middleware[]> => {
    const module = (await import(/* @vite-ignore */ path)) as {
      default: (context: { env: StrapiEnv }) => Middleware[];
    };
    return module.default({ env: strapiEnv(vars) });
  };
  const security = async (vars: Record<string, string>): Promise<Record<string, unknown>> => {
    const entry = (await evaluate(vars)).find(
      (m): m is Exclude<Middleware, string> =>
        typeof m !== "string" && m.name === "strapi::security",
    );
    return entry!.config;
  };

  it("never names the server: strapi::poweredBy is not listed", async () => {
    const names = (await evaluate({})).map((m) => (typeof m === "string" ? m : m.name));
    expect(names).not.toContain("strapi::poweredBy");
    expect(names).toEqual([
      "strapi::logger",
      "strapi::errors",
      "strapi::security",
      "strapi::cors",
      "strapi::query",
      "strapi::body",
      "strapi::session",
      "strapi::favicon",
      "strapi::public",
    ]);
  });

  it("sends nosniff, no-referrer and DENY by default and keeps Strapi's HSTS", async () => {
    const config = await security({});
    expect(config.xContentTypeOptions).toBe(true);
    expect(config.referrerPolicy).toEqual({ policy: ["no-referrer"] });
    expect(config.frameguard).toEqual({ action: "deny" });
    expect(config).not.toHaveProperty("hsts");
  });

  it("takes each header from its variable, an empty one turning it off", async () => {
    const off = await security({
      CAMIS_X_CONTENT_TYPE_OPTIONS: "",
      CAMIS_REFERRER_POLICY: "",
      CAMIS_X_FRAME_OPTIONS: "",
      CAMIS_HSTS_MAX_AGE: "0",
    });
    expect(off).toMatchObject({
      xContentTypeOptions: false,
      referrerPolicy: false,
      frameguard: false,
      hsts: false,
    });
    const set = await security({
      CAMIS_REFERRER_POLICY: "no-referrer, strict-origin-when-cross-origin",
      CAMIS_X_FRAME_OPTIONS: "SAMEORIGIN",
      CAMIS_HSTS_MAX_AGE: "31536000",
      CAMIS_HSTS_PRELOAD: "true",
    });
    expect(set).toMatchObject({
      referrerPolicy: { policy: ["no-referrer", "strict-origin-when-cross-origin"] },
      frameguard: { action: "sameorigin" },
      hsts: { maxAge: 31536000, includeSubDomains: false, preload: true },
    });
  });

  // koa-helmet throws on a value it does not know, which would fail every answer: such a value
  // falls back to the strictest one.
  it("falls back to the strictest value for one helmet would refuse", async () => {
    expect(
      await security({ CAMIS_REFERRER_POLICY: "nobody", CAMIS_X_FRAME_OPTIONS: "ALLOW-FROM x" }),
    ).toMatchObject({
      referrerPolicy: { policy: ["no-referrer"] },
      frameguard: { action: "deny" },
    });
    expect((await security({ CAMIS_HSTS_MAX_AGE: "soon" })).hsts).toBe(false);
  });
});
