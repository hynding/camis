import { describe, expect, it } from "vitest";
import { parseReleaseTag } from "./release-tag";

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
