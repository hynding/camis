import type { Toolchain } from "./record";

export type Failure = { check: string; want: string; got: string };

export type SuiteResult = { name: string; passed: number; failed: number; failures: Failure[] };

/** What one replay against one strapi-php commit found; written by scripts/replay.ts. */
export type ReplaySummary = {
  commit: string;
  version: string;
  toolchain: Toolchain;
  oracle: { ok: true } | { ok: false; step: string; message: string };
  suites: SuiteResult[];
};
