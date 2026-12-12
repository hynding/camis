import { describe, expect, it } from "vitest";
import { setManifestVersion } from "./manifest-version";

describe("setManifestVersion", () => {
  it("changes only the version line, keeping the file's formatting", () => {
    const manifest = '{\n  "name": "@camis/cli",\n  "version": "0.0.0",\n  "private": true\n}\n';
    expect(setManifestVersion(manifest, "0.1.0")).toBe(
      '{\n  "name": "@camis/cli",\n  "version": "0.1.0",\n  "private": true\n}\n',
    );
  });

  it("leaves a dependency's version alone", () => {
    const manifest =
      '{\n  "version": "0.0.0",\n  "devDependencies": {\n    "version": "1.0.0"\n  }\n}\n';
    expect(setManifestVersion(manifest, "0.1.0")).toBe(
      '{\n  "version": "0.1.0",\n  "devDependencies": {\n    "version": "1.0.0"\n  }\n}\n',
    );
  });

  it("refuses a manifest with no top-level version", () => {
    expect(() => setManifestVersion('{\n  "name": "x"\n}\n', "0.1.0")).toThrow(
      "The manifest has no top-level version to set",
    );
  });
});
