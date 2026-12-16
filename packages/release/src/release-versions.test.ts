import { describe, expect, it } from "vitest";
import { checkReleaseVersions, type ReleaseManifests } from "./release-versions";

const manifests = (overrides: Partial<ReleaseManifests> = {}): ReleaseManifests => ({
  root: { path: "package.json", name: "camis", version: "0.1.0" },
  workspace: [
    { path: "packages/cli/package.json", name: "@camis/cli", version: "0.1.0" },
    { path: "packages/expr/package.json", name: "@camis/expr", version: "0.1.0" },
  ],
  strapiPlugin: {
    path: "integrations/strapi-plugin-camis/package.json",
    name: "strapi-plugin-camis",
    version: "5.0.0",
    peerDependencies: { "@strapi/strapi": "^5.0.0" },
  },
  ...overrides,
});

describe("checkReleaseVersions", () => {
  it("accepts one camis version at major 0 and a plugin on Strapi's major", () => {
    expect(checkReleaseVersions(manifests())).toEqual([]);
  });

  it("names a workspace package whose version differs from camis's", () => {
    const problems = checkReleaseVersions(
      manifests({
        workspace: [{ path: "packages/cli/package.json", name: "@camis/cli", version: "0.2.0" }],
      }),
    );
    expect(problems).toEqual([
      "packages/cli/package.json: @camis/cli is 0.2.0, but camis is 0.1.0 (package.json); every camis package shares one version",
    ]);
  });

  it("refuses a camis major other than 0", () => {
    const problems = checkReleaseVersions(
      manifests({
        root: { path: "package.json", name: "camis", version: "1.0.0" },
        workspace: [],
      }),
    );
    expect(problems).toEqual([
      "package.json: camis is 1.0.0; camis stays at major 0 until a 1.0 is decided",
    ]);
  });

  it("refuses a plugin whose major is not Strapi's", () => {
    const problems = checkReleaseVersions(
      manifests({
        strapiPlugin: {
          path: "integrations/strapi-plugin-camis/package.json",
          name: "strapi-plugin-camis",
          version: "0.1.0",
          peerDependencies: { "@strapi/strapi": "^5.0.0" },
        },
      }),
    );
    expect(problems).toEqual([
      "integrations/strapi-plugin-camis/package.json: strapi-plugin-camis is 0.1.0, but its major must be Strapi's, 5 (peerDependencies @strapi/strapi ^5.0.0)",
    ]);
  });

  it("refuses a plugin with no @strapi/strapi peer to take the major from", () => {
    const problems = checkReleaseVersions(
      manifests({
        strapiPlugin: {
          path: "integrations/strapi-plugin-camis/package.json",
          name: "strapi-plugin-camis",
          version: "5.0.0",
        },
      }),
    );
    expect(problems).toEqual([
      "integrations/strapi-plugin-camis/package.json: strapi-plugin-camis has no peerDependencies @strapi/strapi to take Strapi's major from",
    ]);
  });

  it("refuses a version that is not MAJOR.MINOR.PATCH", () => {
    const problems = checkReleaseVersions(
      manifests({ root: { path: "package.json", name: "camis", version: "0.1" }, workspace: [] }),
    );
    expect(problems).toEqual([
      'package.json: camis has version "0.1", which is not MAJOR.MINOR.PATCH[-PRERELEASE]',
    ]);
  });
});
