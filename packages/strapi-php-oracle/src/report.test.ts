import { describe, expect, it } from "vitest";
import { bumpPullRequest, driftIssue, oracleBrokenIssue, ISSUE_LABELS } from "./report";
import type { ReplaySummary } from "./replay-summary";

const change = {
  from: "a".repeat(40),
  to: "b".repeat(40),
  repository: "hynding/strapi-php",
  commits: [{ sha: "b".repeat(40), title: "Say locale null when none is given" }],
  runtimeFiles: ["packages/core/core/src/services/document-service/index.php"],
  changedFiles: 3,
  fromVersion: "5.56.0-beta.1",
  toVersion: "5.57.0-beta.1",
  runUrl: "https://github.com/hynding/camis/actions/runs/1",
};
const summary: ReplaySummary = {
  commit: "b".repeat(40),
  version: "5.57.0-beta.1",
  toolchain: { php: "8.3.7", packages: {}, laravel: "12.41.0", filament: "5.12.0" },
  oracle: { ok: true },
  suites: [],
};
const drifted = {
  name: "populate",
  passed: 51,
  failed: 2,
  failures: [{ check: "connect an unknown documentId", want: 'locale ""', got: 'locale "null"' }],
};

describe("driftIssue", () => {
  const issue = driftIssue(change, summary, {
    kind: "drift",
    drifted: [drifted],
    verified: ["i18n"],
    needsRecording: [{ name: "releases", passed: 0, failed: 4, failures: [] }],
  });

  it("is one standing issue, labelled so the next run finds it", () => {
    expect(issue.title).toBe("strapi-php drift: recorded vectors no longer match");
    expect(issue.labels).toEqual([ISSUE_LABELS.drift]);
  });

  it("says which commits moved, what they touched and which checks changed", () => {
    expect(issue.body).toContain("`aaaaaaa`…`bbbbbbb`");
    expect(issue.body).toContain("Say locale null when none is given");
    expect(issue.body).toContain("packages/core/core/src/services/document-service/index.php");
    expect(issue.body).toContain("5.56.0-beta.1 → 5.57.0-beta.1");
    expect(issue.body).toContain("| populate | 51 | 2 |");
    expect(issue.body).toContain('locale "null"');
    expect(issue.body).toContain(change.runUrl);
  });

  it("lists new suites apart, as needing a recording", () => {
    expect(issue.body).toContain("Needs recording");
    expect(issue.body).toContain("releases");
  });
});

describe("oracleBrokenIssue", () => {
  it("names the step that failed and says it is not drift", () => {
    const issue = oracleBrokenIssue(change, {
      kind: "oracle-broken",
      step: "boot",
      message: "no answer on :1337",
    });
    expect(issue.labels).toEqual([ISSUE_LABELS.oracleBroken]);
    expect(issue.body).toContain("boot");
    expect(issue.body).toContain("no answer on :1337");
    expect(issue.body).toContain("not a behaviour change");
  });
});

describe("bumpPullRequest", () => {
  it("names the new commit and lists the toolchain it was verified with", () => {
    const pr = bumpPullRequest(change, summary, {
      kind: "verified",
      verified: ["i18n", "populate"],
      needsRecording: [],
    });
    expect(pr.title).toBe("strapi-php oracle: verified bbbbbbb (5.57.0-beta.1)");
    expect(pr.body).toContain("Filament 5.12.0");
    expect(pr.body).toContain("2 suites");
  });
});
