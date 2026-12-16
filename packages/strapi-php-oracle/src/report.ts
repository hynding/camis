import type { Commit } from "./compare";
import type { Outcome } from "./outcome";
import type { ReplaySummary, SuiteResult } from "./replay-summary";

export const ISSUE_LABELS = {
  drift: "strapi-php-drift",
  oracleBroken: "strapi-php-oracle-broken",
} as const;

/** strapi-php's move since the record, as the watcher found it. */
export type Change = {
  repository: string;
  from: string;
  to: string;
  fromVersion: string;
  toVersion: string;
  commits: Commit[];
  runtimeFiles: string[];
  changedFiles: number;
  runUrl: string;
};

export type IssueText = { title: string; body: string; labels: string[] };

// A long diff makes an unreadable issue; the run's summary artifact keeps the whole of it.
const MAX_FAILURES_PER_SUITE = 5;
const MAX_LISTED = 40;

const short = (sha: string): string => sha.slice(0, 7);

const commitLink = (change: Change, sha: string): string =>
  `[\`${short(sha)}\`](https://github.com/${change.repository}/commit/${sha})`;

const changeSection = (change: Change): string => {
  const commits = change.commits
    .slice(0, MAX_LISTED)
    .map((c) => `- ${commitLink(change, c.sha)} ${c.title}`);
  const more =
    change.commits.length > MAX_LISTED
      ? [`- … and ${change.commits.length - MAX_LISTED} more`]
      : [];
  const files = change.runtimeFiles.slice(0, MAX_LISTED).map((f) => `- \`${f}\``);
  return [
    `strapi-php moved \`${short(change.from)}\`…\`${short(change.to)}\` ` +
      `([compare](https://github.com/${change.repository}/compare/${change.from}...${change.to})), ` +
      `version ${change.fromVersion} → ${change.toVersion}.`,
    "",
    `### Commits (${change.commits.length})`,
    ...commits,
    ...more,
    "",
    `### Runtime files changed (${change.runtimeFiles.length} of ${change.changedFiles})`,
    ...(files.length > 0 ? files : ["- none"]),
  ].join("\n");
};

const suiteTable = (suites: SuiteResult[]): string =>
  [
    "| Suite | Passed | Failed |",
    "| --- | --- | --- |",
    ...suites.map((s) => `| ${s.name} | ${s.passed} | ${s.failed} |`),
  ].join("\n");

const failureDetails = (suite: SuiteResult): string =>
  [
    `<details><summary>${suite.name}: ${suite.failed} failed</summary>`,
    "",
    ...suite.failures
      .slice(0, MAX_FAILURES_PER_SUITE)
      .flatMap((f) => [`**${f.check}**`, "```", `want ${f.want}`, `got  ${f.got}`, "```"]),
    "</details>",
  ].join("\n");

const needsRecordingSection = (suites: SuiteResult[]): string =>
  suites.length === 0
    ? ""
    : [
        "",
        "### Needs recording (not drift)",
        "These suites are not in the record yet, so they have never been verified against strapi-php. " +
          "Record them with `--record` against the oracle script.",
        ...suites.map((s) => `- ${s.name} (${s.failed} of ${s.passed + s.failed} differ)`),
      ].join("\n");

export const driftIssue = (
  change: Change,
  summary: ReplaySummary,
  outcome: Extract<Outcome, { kind: "drift" }>,
): IssueText => ({
  title: "strapi-php drift: recorded vectors no longer match",
  labels: [ISSUE_LABELS.drift],
  body: [
    `<!-- strapi-php-watch head=${change.to} -->`,
    changeSection(change),
    "",
    "### Suites that differ",
    suiteTable(outcome.drifted),
    "",
    ...outcome.drifted.map(failureDetails),
    needsRecordingSection(outcome.needsRecording),
    "",
    `Still passing: ${outcome.verified.join(", ") || "none"}.`,
    `Toolchain: PHP ${summary.toolchain.php}, Laravel ${summary.toolchain.laravel}, Filament ${summary.toolchain.filament}.`,
    "",
    "### Handling it",
    "For each suite: a Strapi behaviour change is re-recorded and camis follows it; a strapi-php bug is fixed in " +
      "strapi-php. The next run closes this issue once the replay passes. See docs/STRAPI-PHP-ORACLE.md.",
    "",
    `Run: ${change.runUrl}`,
  ].join("\n"),
});

export const oracleBrokenIssue = (
  change: Change,
  outcome: Extract<Outcome, { kind: "oracle-broken" }>,
): IssueText => ({
  title: "strapi-php oracle broken: the replay could not run",
  labels: [ISSUE_LABELS.oracleBroken],
  body: [
    `<!-- strapi-php-watch head=${change.to} -->`,
    `The oracle failed at **${outcome.step}**: ${outcome.message}`,
    "",
    "This is not a behaviour change in strapi-php: no vector was compared. Check the run's log for the step " +
      "that failed and the toolchain versions in its summary.",
    "",
    changeSection(change),
    "",
    `Run: ${change.runUrl}`,
  ].join("\n"),
});

export const bumpPullRequest = (
  change: Change,
  summary: ReplaySummary,
  outcome: Extract<Outcome, { kind: "verified" }>,
): { title: string; body: string } => ({
  title: `strapi-php oracle: verified ${short(change.to)} (${change.toVersion})`,
  body: [
    `Every recorded vector passed against strapi-php ${commitLink(change, change.to)}: ${outcome.verified.length} suites.`,
    `Toolchain: PHP ${summary.toolchain.php}, Laravel ${summary.toolchain.laravel}, Filament ${summary.toolchain.filament}.`,
    needsRecordingSection(outcome.needsRecording),
    "",
    changeSection(change),
    "",
    `Run: ${change.runUrl}`,
  ].join("\n"),
});
