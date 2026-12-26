import { describe, expect, it, vi } from "vitest";
import type { GenerateAdapter, GenerationResult } from "@camis/adapter-kernel";
import { NOTHING_MIRRORED, type Io } from "../io";
import { generateCommand } from "./generate";

// A target whose generation carries notices, whatever a real adapter gives today: a mutant that
// drops the call printing them (#131 review) fails here.
const result: GenerationResult = {
  files: [],
  gaps: { target: "strapi", gaps: [] },
  manifest: { generator: "fake", files: [] },
  notices: ["fix the rows that repeat a value first", "then start the app"],
};
const fakeAdapter: GenerateAdapter = { target: "strapi", generate: () => result };
vi.mock("../registry", () => ({ adapterFor: () => fakeAdapter }));

const files: Record<string, string> = {
  "/p/camis.config.json": JSON.stringify({
    ir: "./camis.json",
    targets: [{ target: "strapi", out: "./out/cms" }],
  }),
  "/p/camis.json": JSON.stringify({ version: 1, contentTypes: [], components: [] }),
};
const io = (lines: string[]): Io => ({
  readFile: (path) =>
    path in files ? Promise.resolve(files[path]!) : Promise.reject(new Error(`ENOENT ${path}`)),
  writeFile: () => Promise.resolve(),
  materialize: () => Promise.resolve(),
  makeDir: () => Promise.resolve(),
  list: () => Promise.resolve([]),
  remove: () => Promise.resolve(),
  mirror: () => Promise.resolve(NOTHING_MIRRORED),
  exec: () => Promise.resolve(0),
  out: (line) => lines.push(line),
  cwd: "/p",
});

describe("generateCommand — a target's notices", () => {
  it("prints each notice the target's generation gives, as a warning, building or not", async () => {
    for (const write of [true, false]) {
      const lines: string[] = [];
      expect(await generateCommand("camis.config.json", io(lines), { write })).toBe(0);
      expect(lines).toContain("⚠ strapi: fix the rows that repeat a value first");
      expect(lines).toContain("⚠ strapi: then start the app");
    }
  });
});
