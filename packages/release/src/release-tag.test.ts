import { describe, expect, it } from "vitest";
import { checkReleaseTag, parseReleaseTag } from "./release-tag";

describe("parseReleaseTag", () => {
  it("reads a camis tag", () => {
    expect(parseReleaseTag("v0.1.0")).toEqual({ product: "camis", version: "0.1.0" });
  });

  it("reads a camis pre-release tag", () => {
    expect(parseReleaseTag("v0.2.0-beta.1")).toEqual({ product: "camis", version: "0.2.0-beta.1" });
  });

  it("reads a strapi-plugin-camis tag", () => {
    expect(parseReleaseTag("strapi-plugin-camis@5.0.0")).toEqual({
      product: "strapi-plugin-camis",
      version: "5.0.0",
    });
  });

  it("refuses any other tag, saying which forms it takes", () => {
    expect(() => parseReleaseTag("release-1")).toThrow(
      'Tag "release-1" is neither vX.Y.Z (camis) nor strapi-plugin-camis@X.Y.Z',
    );
  });
});

describe("checkReleaseTag", () => {
  const manifests = {
    root: { path: "package.json", name: "camis", version: "0.1.0" },
    workspace: [],
    strapiPlugin: {
      path: "integrations/strapi-plugin-camis/package.json",
      name: "strapi-plugin-camis",
      version: "5.0.0",
      peerDependencies: { "@strapi/strapi": "^5.0.0" },
    },
  };

  it("accepts a tag naming the version in the manifests", () => {
    expect(checkReleaseTag("v0.1.0", manifests)).toEqual([]);
    expect(checkReleaseTag("strapi-plugin-camis@5.0.0", manifests)).toEqual([]);
  });

  it("names the manifest a tag disagrees with", () => {
    expect(checkReleaseTag("v0.2.0", manifests)).toEqual([
      "Tag v0.2.0 is camis 0.2.0, but package.json says 0.1.0",
    ]);
    expect(checkReleaseTag("strapi-plugin-camis@5.1.0", manifests)).toEqual([
      "Tag strapi-plugin-camis@5.1.0 is strapi-plugin-camis 5.1.0, but integrations/strapi-plugin-camis/package.json says 5.0.0",
    ]);
  });
});
