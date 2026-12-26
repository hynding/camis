import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const files = (directory: string, ending: string): string[] =>
  readdirSync(join(ROOT, directory))
    .filter((name) => name.endsWith(ending))
    .map((name) => join(directory, name));
const SOURCES = [
  ...files(".github/workflows", ".yml"),
  ...readdirSync(join(ROOT, "packages")).flatMap((name) => {
    try {
      return files(`packages/${name}/scripts`, ".sh");
    } catch {
      return [];
    }
  }),
];

/** A pipe into a command that stops reading once it knows its answer. */
const STOPS_READING = /\|\s*(?:grep\s+(?:-\S+\s+)*(?:-[a-zA-Z]*[qm]|--quiet|--max-count)|head\b)/;

const pipes = (source: string): string[] =>
  source
    // One command over several lines, continued by a backslash or a pipe at the line's end.
    .replace(/(?:\\|(\|))\n\s*/g, "$1 ")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#") && STOPS_READING.test(line));

// What writes into such a pipe is killed (SIGPIPE) when it still has output, and under pipefail
// that fails the step, or not, by timing. The output goes to a file, which is then read.
describe("the workflows' and scripts' pipes", () => {
  it("knows one over several lines and one with other options before", () => {
    expect(pipes("tar xzOf a.tar.gz \\\n  | grep -q x")).toHaveLength(1);
    expect(pipes("a | grep -E -q x\nb | head -1\nc |\n  grep -qF x")).toHaveLength(3);
    expect(pipes("grep -q x file\na | grep x | tail -1\n# a | head")).toEqual([]);
  });

  it.each(SOURCES)("%s writes into none that stops reading", (path) => {
    expect(pipes(readFileSync(join(ROOT, path), "utf8"))).toEqual([]);
  });
});
