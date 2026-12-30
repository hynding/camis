import type {
  GenerationResult,
  ManifestEntry,
  MaterializeOptions,
  MirrorReport,
} from "@camis/adapter-kernel";

export interface Io {
  readFile(path: string): Promise<string>;
  /** Write a file, creating its parent directories. */
  writeFile(path: string, content: string): Promise<void>;
  materialize(
    result: GenerationResult,
    destDir: string,
    options?: MaterializeOptions,
  ): Promise<void>;
  /**
   * Mirror the protected folder over an output the generator has written (`mirrorProtected`):
   * removes what an earlier mirror copied and is gone, names what replaces a generated file.
   */
  mirror(src: string, dest: string, generated: readonly ManifestEntry[]): Promise<MirrorReport>;
  /** The files `mirror` copies from a protected folder; absent, a build knows of none beforehand. */
  protectedFiles?(dir: string): Promise<string[]>;
  /** Create a directory and its parents; an existing directory is not an error. */
  makeDir(path: string): Promise<void>;
  /** The names in a directory. */
  list(dir: string): Promise<string[]>;
  /** Delete a file. */
  remove(path: string): Promise<void>;
  /**
   * Run a child process (stdio inherited), `env` over this one's variables; resolves with its exit
   * code.
   */
  exec(cmd: string, args: string[], cwd: string, env?: Record<string, string>): Promise<number>;
  /** Run a child process and keep its standard output; absent where nothing may be run. */
  capture?(cmd: string, args: string[], cwd: string): Promise<{ code: number; stdout: string }>;
  out(line: string): void;
  cwd: string;
}

/** A mirror that copied nothing: a test double's answer. */
export const NOTHING_MIRRORED: MirrorReport = {
  copied: [],
  removed: [],
  keptChanged: [],
  replacedGenerated: [],
  skippedLinks: [],
  refusedRecorded: [],
};
