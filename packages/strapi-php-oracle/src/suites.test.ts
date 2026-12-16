import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOT_REPLAYED, SUITES, VECTOR_FIXTURES } from "./suites";

const vectorFiles = (dir: string, prefix = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? vectorFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
      : /-vectors\.json$/.test(entry.name)
        ? [`${prefix}${entry.name}`]
        : [],
  );

describe("SUITES", () => {
  it("covers every vector file recorded from strapi-php, so a new one is replayed or said not to be", () => {
    const covered = new Set([
      ...SUITES.flatMap((s) => [s.vectors, ...(s.seed === undefined ? [] : [s.seed])]),
      ...Object.keys(NOT_REPLAYED),
    ]);
    const missing = vectorFiles(VECTOR_FIXTURES).filter((file) => !covered.has(file));
    expect(missing).toEqual([]);
  });

  it("names each suite once", () => {
    const names = SUITES.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
