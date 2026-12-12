import { describe, expect, it } from "vitest";
import { classify, nextRecord } from "./outcome";
import type { OracleRecord } from "./record";
import type { ReplaySummary, SuiteResult } from "./replay-summary";

const record: OracleRecord = {
  repository: "hynding/strapi-php",
  branch: "main",
  commit: "a".repeat(40),
  version: "5.56.0-beta.1",
  verifiedOn: "2026-12-01",
  toolchain: { php: "8.3.6", packages: {}, laravel: "12.40.0", filament: "5.11.3" },
  suites: ["i18n", "populate"],
};
const pass = (name: string): SuiteResult => ({ name, passed: 3, failed: 0, failures: [] });
const fail = (name: string): SuiteResult => ({
  name,
  passed: 2,
  failed: 1,
  failures: [{ check: "connect an unknown documentId", want: '{"a":1}', got: '{"a":2}' }],
});
const summary = (suites: SuiteResult[]): ReplaySummary => ({
  commit: "b".repeat(40),
  version: "5.56.0-beta.2",
  toolchain: {
    php: "8.3.7",
    packages: { "doctrine/dbal": "4.6.1" },
    laravel: "12.41.0",
    filament: "5.12.0",
  },
  oracle: { ok: true },
  suites,
});

describe("classify", () => {
  it("is verified when every suite the record lists still passes", () => {
    expect(classify(record, summary([pass("i18n"), pass("populate")]))).toEqual({
      kind: "verified",
      verified: ["i18n", "populate"],
      needsRecording: [],
    });
  });

  it("is drift when a suite the record verified now fails", () => {
    const outcome = classify(record, summary([pass("i18n"), fail("populate")]));
    expect(outcome.kind).toBe("drift");
    expect(outcome.kind === "drift" && outcome.drifted.map((s) => s.name)).toEqual(["populate"]);
  });

  it("asks for a recording, not a fix, when a suite the record never verified fails", () => {
    expect(classify(record, summary([pass("i18n"), pass("populate"), fail("releases")]))).toEqual({
      kind: "verified",
      verified: ["i18n", "populate"],
      needsRecording: [fail("releases")],
    });
  });

  it("adds a new suite to the verified ones once it passes", () => {
    const outcome = classify(record, summary([pass("i18n"), pass("populate"), pass("releases")]));
    expect(outcome).toEqual({
      kind: "verified",
      verified: ["i18n", "populate", "releases"],
      needsRecording: [],
    });
  });

  it("reports a broken oracle on its own, whatever the suites say", () => {
    const broken: ReplaySummary = {
      ...summary([fail("populate")]),
      oracle: { ok: false, step: "composer install", message: "exit 2" },
    };
    expect(classify(record, broken)).toEqual({
      kind: "oracle-broken",
      step: "composer install",
      message: "exit 2",
    });
  });

  it("counts a verified suite the replay never reached as broken, not as passing", () => {
    expect(classify(record, summary([pass("i18n")]))).toEqual({
      kind: "oracle-broken",
      step: "replay",
      message: "no result for populate",
    });
  });
});

describe("nextRecord", () => {
  it("moves the commit, version and toolchain to what the replay used", () => {
    const s = summary([pass("i18n"), pass("populate"), pass("releases")]);
    const outcome = classify(record, s);
    expect(outcome.kind).toBe("verified");
    if (outcome.kind !== "verified") return;
    expect(nextRecord(record, s, outcome, "2026-12-13")).toEqual({
      ...record,
      commit: s.commit,
      version: s.version,
      verifiedOn: "2026-12-13",
      toolchain: s.toolchain,
      suites: ["i18n", "populate", "releases"],
    });
  });
});
