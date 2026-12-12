import type { OracleRecord } from "./record";
import type { ReplaySummary, SuiteResult } from "./replay-summary";

export type Outcome =
  | { kind: "oracle-broken"; step: string; message: string }
  | { kind: "drift"; drifted: SuiteResult[]; verified: string[]; needsRecording: SuiteResult[] }
  | { kind: "verified"; verified: string[]; needsRecording: SuiteResult[] };

/**
 * A failing suite the record verified is drift. A failing suite it never verified (a new vector
 * file) still needs recording, which is not a reason to raise an alarm.
 */
export const classify = (record: OracleRecord, summary: ReplaySummary): Outcome => {
  if (!summary.oracle.ok)
    return { kind: "oracle-broken", step: summary.oracle.step, message: summary.oracle.message };
  const ran = new Set(summary.suites.map((s) => s.name));
  const missing = record.suites.find((name) => !ran.has(name));
  if (missing !== undefined)
    return { kind: "oracle-broken", step: "replay", message: `no result for ${missing}` };
  const known = new Set(record.suites);
  const failing = summary.suites.filter((s) => s.failed > 0);
  const drifted = failing.filter((s) => known.has(s.name));
  const needsRecording = failing.filter((s) => !known.has(s.name));
  const verified = summary.suites
    .filter((s) => s.failed === 0)
    .map((s) => s.name)
    .sort();
  return drifted.length > 0
    ? { kind: "drift", drifted, verified, needsRecording }
    : { kind: "verified", verified, needsRecording };
};

export const nextRecord = (
  record: OracleRecord,
  summary: ReplaySummary,
  outcome: Extract<Outcome, { kind: "verified" }>,
  today: string,
): OracleRecord => ({
  ...record,
  commit: summary.commit,
  version: summary.version,
  verifiedOn: today,
  toolchain: summary.toolchain,
  suites: outcome.verified,
});
