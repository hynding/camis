import type { Failure, SuiteResult } from "./replay-summary";

// The runners print `FAIL <check>` / `want` / `got` (populate, auth) or `✗ <check>` / `expected` /
// `received` (MCP), then one count line.
const FAILURE = /^(?:FAIL|✗) (.+)\n\s+(?:want|expected) (.*)\n\s+(?:got|received)\s+(.*)$/gm;
const FAILED_COUNT = /(\d+) of (\d+)\b.*failed/;
const OK_COUNT = /OK \((\d+) checks\)/;
const TAIL_LINES = 5;

export const parseRunnerOutput = (name: string, output: string, exitCode: number): SuiteResult => {
  const failures: Failure[] = [...output.matchAll(FAILURE)].map((m) => ({
    check: m[1] ?? "",
    want: m[2] ?? "",
    got: m[3] ?? "",
  }));
  const failed = FAILED_COUNT.exec(output);
  if (failed !== null) {
    const count = Number(failed[1]);
    return { name, passed: Number(failed[2]) - count, failed: count, failures };
  }
  const ok = OK_COUNT.exec(output);
  if (ok !== null && exitCode === 0)
    return { name, passed: Number(ok[1]), failed: 0, failures: [] };
  const tail = output.trim().split("\n").slice(-TAIL_LINES).join("\n");
  return {
    name,
    passed: 0,
    failed: 1,
    failures: [
      { check: `runner stopped (exit ${exitCode})`, want: "a count of checks", got: tail },
    ],
  };
};
