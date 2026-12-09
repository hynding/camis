import { describe, expect, it } from "vitest";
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

  it("name the variables that have no counterpart", () => {
    for (const name of [
      "CAMIS_X_FRAME_OPTIONS",
      "CAMIS_CONTENT_SECURITY_POLICY",
      "CAMIS_HSTS_MAX_AGE",
      "CAMIS_FORCE_HTTPS",
      "strapi::security",
    ])
      expect(SECURITY_HEADERS_GAP.message).toContain(name);
    expect(CONTENT_API_THROTTLE_GAP.message).toContain("CAMIS_REST_THROTTLE_PER_MINUTE");
  });
});
