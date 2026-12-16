import { describe, expect, it } from "vitest";
import { summarizeCompare } from "./compare";

describe("summarizeCompare", () => {
  it("keeps each commit's first line and only the runtime files", () => {
    const api = {
      status: "ahead",
      ahead_by: 2,
      commits: [
        { sha: "c".repeat(40), commit: { message: "Port cors.ts\n\nDetails" } },
        { sha: "d".repeat(40), commit: { message: "Docs" } },
      ],
      files: [
        { filename: "packages/core/core/src/middlewares/cors.php", status: "modified" },
        { filename: "docs/README.md", status: "modified" },
      ],
    };
    expect(summarizeCompare(api)).toEqual({
      commits: [
        { sha: "c".repeat(40), title: "Port cors.ts" },
        { sha: "d".repeat(40), title: "Docs" },
      ],
      runtimeFiles: ["packages/core/core/src/middlewares/cors.php"],
      changedFiles: 2,
    });
  });

  it("treats a compare without files as no runtime change", () => {
    expect(summarizeCompare({ commits: [] })).toEqual({
      commits: [],
      runtimeFiles: [],
      changedFiles: 0,
    });
  });
});
