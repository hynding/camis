import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MANIFEST_PATH } from "./manifest";
import { stableJson } from "./stable-json";
import type { GenerationResult, Manifest } from "./types";

export interface MaterializeOptions {
  /**
   * Whether a file the output already holds, which no earlier build wrote, may be overwritten: an
   * app camis generates is its own, but one it embeds a panel into is the host's.
   */
  claimExisting?: boolean;
}

export const materialize = async (
  result: GenerationResult,
  destDir: string,
  options: MaterializeOptions = {},
): Promise<void> => {
  const manifestAbs = join(destDir, MANIFEST_PATH);
  let prior: Manifest | undefined;
  if (existsSync(manifestAbs)) {
    prior = JSON.parse(await readFile(manifestAbs, "utf8")) as Manifest;
  }

  const newPaths = new Set(result.files.map((f) => f.path));
  if (options.claimExisting === false) {
    const written = new Set((prior?.files ?? []).map((entry) => entry.path));
    const held = result.files
      .map((f) => f.path)
      .filter((path) => !written.has(path) && existsSync(join(destDir, path)));
    if (held.length > 0) {
      throw new Error(
        `${destDir} already holds ${held.join(", ")}, which no camis build wrote: move or delete ${held.length === 1 ? "it" : "them"} first`,
      );
    }
  }
  if (prior) {
    for (const entry of prior.files) {
      if (entry.mode === "overwrite" && !newPaths.has(entry.path)) {
        await rm(join(destDir, entry.path), { force: true });
      }
    }
  }

  for (const file of result.files) {
    const abs = join(destDir, file.path);
    if ((file.mode ?? "overwrite") === "seed" && existsSync(abs)) continue;
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, file.content, "utf8");
  }

  await mkdir(dirname(manifestAbs), { recursive: true });
  await writeFile(manifestAbs, stableJson(result.manifest), "utf8");
};
