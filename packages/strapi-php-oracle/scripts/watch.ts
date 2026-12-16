// The daily strapi-php watch, in two halves around the replay (strapi-php-watch.yml):
//   check  — has strapi-php's branch moved past the record? Writes change.json and the step outputs.
//   report — classifies the replay's summary and opens, updates or closes the watcher's issues, or
//            moves the record forward in a pull request that it merges (the replay was its check).
//
// usage: watch.ts check [--force] [--out change.json]
//        watch.ts report --change change.json --summary summary.json
// Needs GITHUB_TOKEN and GITHUB_REPOSITORY (camis); GITHUB_OUTPUT and GITHUB_SERVER_URL/RUN_ID in CI.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { issueHead, planActions, type Finding, type OpenIssues } from "../src/actions";
import { summarizeCompare } from "../src/compare";
import { classify, nextRecord } from "../src/outcome";
import { formatRecord, parseRecord, type OracleRecord } from "../src/record";
import type { ReplaySummary } from "../src/replay-summary";
import {
  bumpPullRequest,
  driftIssue,
  ISSUE_LABELS,
  oracleBrokenIssue,
  type Change,
} from "../src/report";
import { GitHub } from "./github";

export const RECORD_PATH = "packages/strapi-php-oracle/strapi-php.json";
const recordFile = fileURLToPath(new URL("../strapi-php.json", import.meta.url));

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    force: { type: "boolean", default: false },
    out: { type: "string", default: "change.json" },
    change: { type: "string" },
    summary: { type: "string" },
  },
});
const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};
const output = (name: string, value: string): void => {
  console.log(`${name}=${value}`);
  if (process.env.GITHUB_OUTPUT !== undefined)
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
};

const readRecord = (): OracleRecord => {
  const parsed = parseRecord(JSON.parse(readFileSync(recordFile, "utf8")));
  if (!parsed.ok) throw new Error(`${RECORD_PATH}: ${parsed.error}`);
  return parsed.value;
};

const github = new GitHub(process.env.GITHUB_TOKEN);
const runUrl = (): string =>
  process.env.GITHUB_RUN_ID === undefined
    ? "(a local run)"
    : `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${env("GITHUB_REPOSITORY")}/actions/runs/${process.env.GITHUB_RUN_ID}`;

const versionAt = async (repo: string, ref: string): Promise<string> => {
  const file = await github.call<{ content: string }>(
    "GET",
    `/repos/${repo}/contents/composer.json?ref=${ref}`,
  );
  const composer = JSON.parse(Buffer.from(file.content, "base64").toString("utf8")) as {
    version?: string;
  };
  return composer.version ?? "unknown";
};

const check = async (): Promise<void> => {
  const record = readRecord();
  const head = await github.call<{ sha: string }>(
    "GET",
    `/repos/${record.repository}/commits/${record.branch}`,
  );
  const moved = head.sha !== record.commit;
  output("head", head.sha);
  output("moved", String(moved || values.force));
  if (!moved && !values.force) return;
  const compare = summarizeCompare(
    moved
      ? await github.call(
          "GET",
          `/repos/${record.repository}/compare/${record.commit}...${head.sha}`,
        )
      : {},
  );
  const change: Change = {
    repository: record.repository,
    from: record.commit,
    to: head.sha,
    fromVersion: record.version,
    toVersion: await versionAt(record.repository, head.sha),
    ...compare,
    runUrl: runUrl(),
  };
  writeFileSync(values.out, `${JSON.stringify(change, null, 2)}\n`);
  console.log(
    `strapi-php ${record.commit.slice(0, 7)} → ${head.sha.slice(0, 7)}: ${compare.commits.length} commits, ` +
      `${compare.runtimeFiles.length} runtime files`,
  );
};

const openIssues = async (repo: string): Promise<OpenIssues> => {
  const first = async (label: string) => {
    const [issue] = await github.openIssues(repo, label);
    return issue === undefined ? undefined : { number: issue.number, head: issueHead(issue.body) };
  };
  const drift = await first(ISSUE_LABELS.drift);
  const oracleBroken = await first(ISSUE_LABELS.oracleBroken);
  return {
    ...(drift === undefined ? {} : { drift }),
    ...(oracleBroken === undefined ? {} : { oracleBroken }),
  };
};

/** Commits the new record on a branch, opens the PR and merges it: the replay that just passed is its check. */
const bump = async (
  repo: string,
  record: OracleRecord,
  change: Change,
  summary: ReplaySummary,
  finding: Extract<ReturnType<typeof classify>, { kind: "verified" }>,
): Promise<void> => {
  const base = (await github.call<{ default_branch: string }>("GET", `/repos/${repo}`))
    .default_branch;
  const baseSha = (
    await github.call<{ object: { sha: string } }>("GET", `/repos/${repo}/git/ref/heads/${base}`)
  ).object.sha;
  const branch = `strapi-php-oracle/${change.to.slice(0, 7)}`;
  await github
    .call("POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseSha })
    .catch(async (error: Error) => {
      if (!error.message.includes(" 422:")) throw error;
      await github.call("PATCH", `/repos/${repo}/git/refs/heads/${branch}`, {
        sha: baseSha,
        force: true,
      });
    });
  const current = await github.call<{ sha: string }>(
    "GET",
    `/repos/${repo}/contents/${RECORD_PATH}?ref=${branch}`,
  );
  const next = nextRecord(record, summary, finding, new Date().toISOString().slice(0, 10));
  const pr = bumpPullRequest(change, summary, finding);
  await github.call("PUT", `/repos/${repo}/contents/${RECORD_PATH}`, {
    message: pr.title,
    content: Buffer.from(formatRecord(next)).toString("base64"),
    sha: current.sha,
    branch,
  });
  const opened = await github.call<{ number: number; html_url: string }>(
    "POST",
    `/repos/${repo}/pulls`,
    { title: pr.title, body: pr.body, head: branch, base },
  );
  await github.call("PUT", `/repos/${repo}/pulls/${opened.number}/merge`, {
    merge_method: "squash",
  });
  await github.call("DELETE", `/repos/${repo}/git/refs/heads/${branch}`).catch(() => undefined);
  console.log(`record moved to ${change.to.slice(0, 7)}: ${opened.html_url}`);
};

/** A replay that died before writing its summary is the oracle's failure. */
const readSummary = (file: string, change: Change): ReplaySummary => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as ReplaySummary;
  } catch {
    return {
      commit: change.to,
      version: change.toVersion,
      toolchain: { php: "unknown", packages: {}, laravel: "unknown", filament: "unknown" },
      oracle: {
        ok: false,
        step: "replay",
        message: "the replay wrote no summary; see the run's log",
      },
      suites: [],
    };
  }
};

const report = async (): Promise<void> => {
  if (values.change === undefined || values.summary === undefined)
    throw new Error("report needs --change and --summary");
  const repo = env("GITHUB_REPOSITORY");
  const record = readRecord();
  const change = JSON.parse(readFileSync(values.change, "utf8")) as Change;
  const summary = readSummary(values.summary, change);
  const outcome = classify(record, summary);
  const finding: Finding =
    outcome.kind === "oracle-broken"
      ? { kind: "oracle-broken", issue: oracleBrokenIssue(change, outcome), head: change.to }
      : outcome.kind === "drift"
        ? { kind: "drift", issue: driftIssue(change, summary, outcome), head: change.to }
        : { kind: "verified", head: change.to };
  output("outcome", outcome.kind);
  await github.ensureLabel(
    repo,
    ISSUE_LABELS.drift,
    "d93f0b",
    "strapi-php answers differently from camis's recorded vectors",
  );
  await github.ensureLabel(
    repo,
    ISSUE_LABELS.oracleBroken,
    "fbca04",
    "The strapi-php oracle could not install, boot or run",
  );
  for (const action of planActions(finding, await openIssues(repo))) {
    switch (action.kind) {
      case "open":
        await github.call("POST", `/repos/${repo}/issues`, action.issue);
        break;
      case "update":
        await github.call("PATCH", `/repos/${repo}/issues/${action.number}`, {
          body: action.issue.body,
        });
        await github.call("POST", `/repos/${repo}/issues/${action.number}/comments`, {
          body: action.comment,
        });
        break;
      case "close":
        await github.call("POST", `/repos/${repo}/issues/${action.number}/comments`, {
          body: action.comment,
        });
        await github.call("PATCH", `/repos/${repo}/issues/${action.number}`, {
          state: "closed",
          state_reason: "completed",
        });
        break;
      case "bump":
        if (outcome.kind === "verified" && change.from !== change.to)
          await bump(repo, record, change, summary, outcome);
        break;
    }
  }
};

const command = positionals[0];
if (command === "check") await check();
else if (command === "report") await report();
else {
  console.error(
    "usage: watch.ts check [--force] [--out change.json] | report --change F --summary F",
  );
  process.exit(2);
}
