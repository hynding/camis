import { describe, expect, it } from "vitest";
import { changelogSection } from "./changelog-section";

const changelog = `# Changelog

## [Unreleased]

- Work in progress.

## [0.2.0] - 2026-12-20

### Added

- Content Releases.

## [0.1.0] - 2026-12-12

- First tagged release.
`;

describe("changelogSection", () => {
  it("returns the body under a version's heading, up to the next version", () => {
    expect(changelogSection(changelog, "0.2.0")).toBe("### Added\n\n- Content Releases.");
  });

  it("returns the last section, up to the end", () => {
    expect(changelogSection(changelog, "0.1.0")).toBe("- First tagged release.");
  });

  it("refuses a version the changelog has no section for", () => {
    expect(() => changelogSection(changelog, "0.3.0")).toThrow(
      "The changelog has no ## [0.3.0] section; add one before tagging",
    );
  });
});
