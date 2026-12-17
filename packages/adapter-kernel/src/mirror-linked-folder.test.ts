import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mirrorProtected } from "./mirror";

// Some Node releases (seen on Node 26 on macOS) follow a linked folder when `readdir` is asked to
// recurse. Emulate that here, so the mirror is checked against it on every Node CI runs.
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  const following = async (dir: string): Promise<import("node:fs").Dirent[]> => {
    const all: import("node:fs").Dirent[] = [];
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      all.push(e);
      const at = join(dir, e.name);
      if (e.isDirectory() || (e.isSymbolicLink() && (await fs.stat(at)).isDirectory())) {
        all.push(...(await following(at)));
      }
    }
    return all;
  };
  const readdir = ((path: string, options?: { recursive?: boolean; withFileTypes?: boolean }) =>
    options?.recursive && options.withFileTypes
      ? following(path)
      : fs.readdir(path, options as never)) as typeof fs.readdir;
  return { ...fs, readdir, default: { ...fs, readdir } };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "camis-mirror-link-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const put = async (path: string, content: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
};

describe("mirrorProtected on a Node whose recursive readdir follows linked folders", () => {
  it("copies nothing from inside a linked folder", async () => {
    const protectedDir = join(root, "protected");
    const out = join(root, "out");
    await put(join(root, "outside/secret.txt"), "SECRET");
    await put(join(protectedDir, "app/Hooks/Mine.php"), "MINE");
    await symlink(join(root, "outside"), join(protectedDir, "folder"));
    await mkdir(out, { recursive: true });

    const report = await mirrorProtected(protectedDir, out, []);

    expect(report.copied).toEqual(["app/Hooks/Mine.php"]);
    expect(report.skippedLinks).toEqual(["folder"]);
    expect(existsSync(join(out, "folder/secret.txt"))).toBe(false);
  });
});
