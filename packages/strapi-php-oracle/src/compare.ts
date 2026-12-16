import { isRuntimeFile } from "./runtime-files";

export type Commit = { sha: string; title: string };
export type CompareSummary = { commits: Commit[]; runtimeFiles: string[]; changedFiles: number };

type CompareApi = {
  commits?: { sha: string; commit: { message: string } }[];
  files?: { filename: string }[];
};

/** GitHub's `compare/{base}...{head}` answer, cut to what the watcher reports. */
export const summarizeCompare = (api: CompareApi): CompareSummary => {
  const files = api.files ?? [];
  return {
    commits: (api.commits ?? []).map((c) => ({
      sha: c.sha,
      title: c.commit.message.split("\n")[0] ?? "",
    })),
    runtimeFiles: files.map((f) => f.filename).filter(isRuntimeFile),
    changedFiles: files.length,
  };
};
