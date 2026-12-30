import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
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
  /** Links in the protected folder, not copied: a link could reach past the folder. */
  skippedLinks: string[];
  /**
   * Paths the record names that it could not have written (outside the output, not plain, or
   * reached through a link), never deleted.
   */
  refusedRecorded: string[];
}

// Code point order, the same on every machine (localeCompare follows the locale).
const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const hashOf = (content: Buffer): string => createHash("sha256").update(content).digest("hex");

const toPosix = (dir: string, at: string): string => relative(dir, at).split(sep).join("/");

/**
 * The protected folder's files, and its links, which are not followed. Walked one folder at a time,
 * not with a recursive `readdir`: some Node releases follow a linked folder when asked to recurse.
 */
const entriesUnder = async (dir: string): Promise<{ files: string[]; links: string[] }> => {
  const files: string[] = [];
  const links: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const e of await readdir(folder, { withFileTypes: true })) {
      const at = join(folder, e.name);
      if (e.isSymbolicLink()) links.push(toPosix(dir, at));
      else if (e.isDirectory()) await walk(at);
      else if (e.isFile()) files.push(toPosix(dir, at));
    }
  };
  await walk(dir);
  return { files: files.sort(byPath), links: links.sort(byPath) };
};

/**
 * The files `mirrorProtected` copies from a protected folder, in path order; none where the folder
 * does not exist (the mirror itself fails on it).
 */
export const protectedFiles = async (protectedDir: string): Promise<string[]> =>
  existsSync(protectedDir) ? (await entriesUnder(protectedDir)).files : [];

const isRecord = (value: unknown): value is ProtectedRecord =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as { files?: unknown }).files) &&
  (value as { files: unknown[] }).files.every(
    (f) =>
      typeof f === "object" &&
      f !== null &&
      typeof (f as { path?: unknown }).path === "string" &&
      typeof (f as { sha256?: unknown }).sha256 === "string" &&
      /^[0-9a-f]{64}$/.test((f as { sha256: string }).sha256),
  );

const readRecord = async (out: string): Promise<ProtectedRecord> => {
  const at = join(out, PROTECTED_RECORD_PATH);
  if (!existsSync(at)) return { files: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(at, "utf8"));
  } catch {
    parsed = undefined;
  }
  if (!isRecord(parsed)) {
    throw new Error(
      `${at}: not a record camis wrote ({ files: [{ path, sha256 }] }); delete it to mirror again, which then removes nothing`,
    );
  }
  return parsed;
};

/** A path the mirror itself records: relative, in plain form, inside the output and not its records. */
const isPlainPath = (path: string): boolean =>
  path !== "" &&
  !path.includes("\\") &&
  !path.startsWith("/") &&
  posix.normalize(path) === path &&
  !path.split("/").some((segment) => segment === ".." || segment === "." || segment === "") &&
  path !== RECORDS_FOLDER &&
  !path.startsWith(`${RECORDS_FOLDER}/`);

/** Whether the path, or a folder on the way to it inside the output, is a link. */
const throughLink = async (out: string, path: string): Promise<boolean> => {
  let at = out;
  for (const segment of path.split("/")) {
    at = join(at, segment);
    const stats = await lstat(at).catch(() => undefined);
    if (stats === undefined) return false;
    if (stats.isSymbolicLink()) return true;
  }
  return false;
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
 * `.camis/protected.json`; an output mirrored before that record existed has nothing removed. The
 * record is not trusted: a path it names outside the output, not in plain form, or reached through
 * a link is never deleted. A link in the protected folder is not copied, but named.
 */
export const mirrorProtected = async (
  protectedDir: string,
  out: string,
  generated: readonly ManifestEntry[],
): Promise<MirrorReport> => {
  const { files, links } = await entriesUnder(protectedDir);
  const reserved = [...files, ...links].find(
    (p) => p === RECORDS_FOLDER || p.startsWith(`${RECORDS_FOLDER}/`),
  );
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
  const refusedRecorded: string[] = [];
  for (const entry of (await readRecord(out)).files) {
    if (current.has(entry.path) || generatedPaths.has(entry.path)) continue;
    if (!isPlainPath(entry.path) || (await throughLink(out, entry.path))) {
      refusedRecorded.push(entry.path);
      continue;
    }
    const at = join(out, entry.path);
    if (!existsSync(at)) continue;
    if (hashOf(await readFile(at)) !== entry.sha256) {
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
    record.files.push({ path, sha256: hashOf(content) });
  }
  await mkdir(join(out, RECORDS_FOLDER), { recursive: true });
  await writeFile(join(out, PROTECTED_RECORD_PATH), stableJson(record), "utf8");

  return {
    copied: files,
    removed,
    keptChanged,
    replacedGenerated: files.filter((p) => overwritten.has(p)),
    skippedLinks: links,
    refusedRecorded: refusedRecorded.sort(byPath),
  };
};
