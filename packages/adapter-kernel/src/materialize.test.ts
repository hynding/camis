import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest } from "./manifest";
import { materialize } from "./materialize";
import type { GenerationResult } from "./types";

const result = (files: GenerationResult["files"]): GenerationResult => ({
  files,
  manifest: buildManifest(files),
  gaps: { target: "t", gaps: [] },
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "camis-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("materialize", () => {
  it("writes overwrite files and the manifest", async () => {
    await materialize(result([{ path: "src/a.ts", content: "A" }]), dir);
    expect(await readFile(join(dir, "src/a.ts"), "utf8")).toBe("A");
    expect(existsSync(join(dir, ".camis/manifest.json"))).toBe(true);
  });

  it("leaves a protected (unmanaged) file untouched across regen", async () => {
    await materialize(result([{ path: "src/a.ts", content: "A" }]), dir);
    await writeFile(join(dir, "hand.ts"), "MINE");
    await materialize(result([{ path: "src/a.ts", content: "A2" }]), dir);
    expect(await readFile(join(dir, "hand.ts"), "utf8")).toBe("MINE");
    expect(await readFile(join(dir, "src/a.ts"), "utf8")).toBe("A2");
  });

  it("deletes an overwrite file dropped from the new manifest", async () => {
    await materialize(
      result([
        { path: "a.ts", content: "A" },
        { path: "b.ts", content: "B" },
      ]),
      dir,
    );
    await materialize(result([{ path: "a.ts", content: "A" }]), dir);
    expect(existsSync(join(dir, "b.ts"))).toBe(false);
    expect(existsSync(join(dir, "a.ts"))).toBe(true);
  });
});

describe("materialize seed mode", () => {
  it("writes a seed file when absent but never overwrites a user-modified one", async () => {
    await materialize(result([{ path: ".env", content: "ORIGINAL", mode: "seed" }]), dir);
    await writeFile(join(dir, ".env"), "USER_EDITED");
    await materialize(result([{ path: ".env", content: "ORIGINAL", mode: "seed" }]), dir);
    expect(await readFile(join(dir, ".env"), "utf8")).toBe("USER_EDITED");
  });
});

describe("materialize into an app it does not own", () => {
  const unowned = { claimExisting: false } as const;

  it("refuses, writing nothing, a path the app already holds that no earlier build wrote", async () => {
    await writeFile(join(dir, "mine.php"), "HOST");
    await expect(
      materialize(
        result([
          { path: "new.php", content: "N" },
          { path: "mine.php", content: "CAMIS" },
        ]),
        dir,
        unowned,
      ),
    ).rejects.toThrow(/mine\.php/);
    expect(await readFile(join(dir, "mine.php"), "utf8")).toBe("HOST");
    expect(existsSync(join(dir, "new.php"))).toBe(false);
    expect(existsSync(join(dir, ".camis/manifest.json"))).toBe(false);
  });

  it("overwrites what an earlier build wrote", async () => {
    await materialize(result([{ path: "a.php", content: "A" }]), dir, unowned);
    await materialize(result([{ path: "a.php", content: "A2" }]), dir, unowned);
    expect(await readFile(join(dir, "a.php"), "utf8")).toBe("A2");
  });
});
