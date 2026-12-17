import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { sha256 } from "./manifest";
import { stableJson } from "./stable-json";
import type { ManifestEntry } from "./types";

/** What the last mirror copied into an output, so the next one knows what it owns there. */
export const PROTECTED_RECORD_PATH = ".camis/protected.json";

const RECORDS_FOLDER = ".camis";

interface ProtectedRecord {
  files: { path: string; sha256: string }[];
}

export interface MirrorReport {
  /** Every protected file copied, in path order. */
  copied: string[];
  /** Files the last mirror copied, now gone from the protected folder, deleted from the output. */
  removed: string[];
  /** Files the last mirror copied, now gone from the protected folder, kept since they changed in the output. */
  keptChanged: string[];
  /** Protected files that replace a file the generator writes (and rewrites on every build). */
  replacedGenerated: string[];
}

const filesUnder = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort((a, b) => a.localeCompare(b));
};

const readRecord = async (out: string): Promise<ProtectedRecord> => {
  const at = join(out, PROTECTED_RECORD_PATH);
  if (!existsSync(at)) return { files: [] };
  return JSON.parse(await readFile(at, "utf8")) as ProtectedRecord;
};

/** Removes $folder and each parent left empty, up to (not including) $root. */
const removeEmptyFolders = async (root: string, folder: string): Promise<void> => {
  let current = folder;
  while (current !== root && current.startsWith(root + sep)) {
    if ((await readdir(current)).length > 0) return;
    await rmdir(current);
    current = dirname(current);
  }
};

/**
 * Copies the protected folder over a generated output, after the generator has written it. A file
 * the previous mirror copied that is no longer protected is deleted, unless it changed in the output
 * since (then it is kept and named), or the generator writes that path (it has just written it
 * again). A protected file at a path the generator writes replaces it, and is named, so a project
 * learns when camis starts to generate a file it protects. What was copied is recorded in
 * `.camis/protected.json`; an output mirrored before that record existed has nothing removed.
 */
export const mirrorProtected = async (
  protectedDir: string,
  out: string,
  generated: readonly ManifestEntry[],
): Promise<MirrorReport> => {
  const files = await filesUnder(protectedDir);
  const reserved = files.find((p) => p === RECORDS_FOLDER || p.startsWith(`${RECORDS_FOLDER}/`));
  if (reserved !== undefined) {
    throw new Error(
      `${protectedDir}/${reserved}: the output's ${RECORDS_FOLDER}/ folder holds camis's own records and cannot be protected`,
    );
  }
  const generatedPaths = new Set(generated.map((e) => e.path));
  const overwritten = new Set(generated.filter((e) => e.mode === "overwrite").map((e) => e.path));
  const current = new Set(files);

  const removed: string[] = [];
  const keptChanged: string[] = [];
  for (const entry of (await readRecord(out)).files) {
    if (current.has(entry.path) || generatedPaths.has(entry.path)) continue;
    const at = join(out, entry.path);
    if (!existsSync(at)) continue;
    if (sha256(await readFile(at, "utf8")) !== entry.sha256) {
      keptChanged.push(entry.path);
      continue;
    }
    await rm(at);
    await removeEmptyFolders(out, dirname(at));
    removed.push(entry.path);
  }

  const record: ProtectedRecord = { files: [] };
  for (const path of files) {
    const content = await readFile(join(protectedDir, path));
    await mkdir(dirname(join(out, path)), { recursive: true });
    await writeFile(join(out, path), content);
    record.files.push({ path, sha256: sha256(content.toString("utf8")) });
  }
  await mkdir(join(out, RECORDS_FOLDER), { recursive: true });
  await writeFile(join(out, PROTECTED_RECORD_PATH), stableJson(record), "utf8");

  return {
    copied: files,
    removed,
    keptChanged,
    replacedGenerated: files.filter((p) => overwritten.has(p)),
  };
};
