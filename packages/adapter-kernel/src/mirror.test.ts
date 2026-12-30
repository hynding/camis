import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildManifest } from "./manifest";
import { mirrorProtected, protectedFiles, PROTECTED_RECORD_PATH } from "./mirror";

let root: string;
let protectedDir: string;
let out: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "camis-mirror-"));
  protectedDir = join(root, "protected");
  out = join(root, "out");
  await mkdir(protectedDir, { recursive: true });
  await mkdir(out, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const put = async (dir: string, path: string, content: string): Promise<void> => {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), content, "utf8");
};
const generated = buildManifest([
  { path: "app/Providers/AppServiceProvider.php", content: "generated" },
  { path: "app/Hooks/Seeded.php", content: "seed", mode: "seed" },
]).files;

describe("protectedFiles", () => {
  it("names what a mirror copies before it does: no link, and nothing of a folder not there", async () => {
    await put(protectedDir, "src/index.ts", "MINE");
    await put(protectedDir, "config/middlewares.ts", "MINE");
    await symlink(join(protectedDir, "src/index.ts"), join(protectedDir, "src/linked.ts"));
    const named = await protectedFiles(protectedDir);
    expect(named).toEqual(["config/middlewares.ts", "src/index.ts"]);
    expect((await mirrorProtected(protectedDir, out, generated)).copied).toEqual(named);
    expect(await protectedFiles(join(root, "absent"))).toEqual([]);
  });
});

describe("mirrorProtected", () => {
  it("copies every protected file into the output and records what it copied", async () => {
    await put(protectedDir, "app/Hooks/Mine.php", "MINE");
    await put(protectedDir, "public/.htaccess", "HT");
    const report = await mirrorProtected(protectedDir, out, generated);
    expect(await readFile(join(out, "app/Hooks/Mine.php"), "utf8")).toBe("MINE");
    expect(await readFile(join(out, "public/.htaccess"), "utf8")).toBe("HT");
    expect(report.copied).toEqual(["app/Hooks/Mine.php", "public/.htaccess"]);
    expect(existsSync(join(out, PROTECTED_RECORD_PATH))).toBe(true);
  });

  // #147: a file removed from the protected directory stayed in every app built before.
  it("deletes a file it mirrored before once it is gone from the protected directory", async () => {
    await put(protectedDir, "app/Summary/SummaryNoStore.php", "OLD");
    await put(protectedDir, "app/Hooks/Mine.php", "MINE");
    await mirrorProtected(protectedDir, out, generated);
    await rm(join(protectedDir, "app/Summary"), { recursive: true });

    const report = await mirrorProtected(protectedDir, out, generated);

    expect(existsSync(join(out, "app/Summary/SummaryNoStore.php"))).toBe(false);
    // The folder it leaves empty goes too; one holding anything else stays.
    expect(existsSync(join(out, "app/Summary"))).toBe(false);
    expect(existsSync(join(out, "app/Hooks/Mine.php"))).toBe(true);
    expect(report.removed).toEqual(["app/Summary/SummaryNoStore.php"]);
    // A third run has nothing left to remove.
    expect((await mirrorProtected(protectedDir, out, generated)).removed).toEqual([]);
  });

  it("keeps, and names, a file it mirrored that was changed in the output since", async () => {
    await put(protectedDir, "app/Old.php", "OLD");
    await mirrorProtected(protectedDir, out, generated);
    await rm(join(protectedDir, "app/Old.php"));
    await writeFile(join(out, "app/Old.php"), "EDITED IN THE APP", "utf8");

    const report = await mirrorProtected(protectedDir, out, generated);

    expect(await readFile(join(out, "app/Old.php"), "utf8")).toBe("EDITED IN THE APP");
    expect(report.removed).toEqual([]);
    expect(report.keptChanged).toEqual(["app/Old.php"]);
  });

  it("never deletes a path the generator writes, which the generator has just written again", async () => {
    await put(protectedDir, "app/Providers/AppServiceProvider.php", "PROTECTED");
    await mirrorProtected(protectedDir, out, generated);
    await rm(join(protectedDir, "app/Providers/AppServiceProvider.php"));
    await writeFile(join(out, "app/Providers/AppServiceProvider.php"), "generated", "utf8");

    const report = await mirrorProtected(protectedDir, out, generated);

    expect(await readFile(join(out, "app/Providers/AppServiceProvider.php"), "utf8")).toBe(
      "generated",
    );
    expect(report.removed).toEqual([]);
  });

  it("leaves a file it never mirrored alone, in an app mirrored before it kept a record", async () => {
    await put(out, "app/Unknown.php", "WHOSE");
    const report = await mirrorProtected(protectedDir, out, generated);
    expect(await readFile(join(out, "app/Unknown.php"), "utf8")).toBe("WHOSE");
    expect(report.removed).toEqual([]);
  });

  // #131: a protected file that replaces a generated one wins silently.
  it("names each protected file that replaces a file the generator writes", async () => {
    await put(protectedDir, "app/Providers/AppServiceProvider.php", "PROTECTED");
    await put(protectedDir, "app/Hooks/Seeded.php", "MINE");
    await put(protectedDir, "app/Hooks/Mine.php", "MINE");

    const report = await mirrorProtected(protectedDir, out, generated);

    expect(report.replacedGenerated).toEqual(["app/Providers/AppServiceProvider.php"]);
    expect(await readFile(join(out, "app/Providers/AppServiceProvider.php"), "utf8")).toBe(
      "PROTECTED",
    );
  });

  it("refuses to mirror into the output's .camis folder, which holds the generator's records", async () => {
    await put(protectedDir, ".camis/manifest.json", "{}");
    await expect(mirrorProtected(protectedDir, out, generated)).rejects.toThrow(
      ".camis/manifest.json",
    );
  });

  it("never deletes a path the generator wrote again, even with the content it mirrored", async () => {
    await put(protectedDir, "app/Providers/AppServiceProvider.php", "generated");
    await mirrorProtected(protectedDir, out, generated);
    await rm(join(protectedDir, "app/Providers/AppServiceProvider.php"));

    const report = await mirrorProtected(protectedDir, out, generated);

    expect(await readFile(join(out, "app/Providers/AppServiceProvider.php"), "utf8")).toBe(
      "generated",
    );
    expect(report.removed).toEqual([]);
    expect(report.keptChanged).toEqual([]);
  });

  it("tells a binary file changed in the output from the one it mirrored, byte for byte", async () => {
    await mkdir(join(protectedDir, "public"), { recursive: true });
    await writeFile(join(protectedDir, "public/logo.bin"), Buffer.from([0xff]));
    await mirrorProtected(protectedDir, out, generated);
    await rm(join(protectedDir, "public/logo.bin"));
    await writeFile(join(out, "public/logo.bin"), Buffer.from([0xfe]));

    const report = await mirrorProtected(protectedDir, out, generated);

    expect(report.keptChanged).toEqual(["public/logo.bin"]);
    expect(await readFile(join(out, "public/logo.bin"))).toEqual(Buffer.from([0xfe]));
  });

  describe("a record it did not write", () => {
    const hashOf = (content: string): string =>
      createHash("sha256").update(content, "utf8").digest("hex");
    const record = async (paths: string[], content = "VICTIM"): Promise<void> =>
      put(
        out,
        PROTECTED_RECORD_PATH,
        JSON.stringify({ files: paths.map((path) => ({ path, sha256: hashOf(content) })) }),
      );

    it("deletes nothing outside the output, nor through a path that is not plain", async () => {
      await put(root, "outside/victim.txt", "VICTIM");
      await put(out, "app/victim.txt", "VICTIM");
      await record([
        "../outside/victim.txt",
        join(root, "outside/victim.txt"),
        "app/../app/victim.txt",
        "./app/victim.txt",
        "app//victim.txt",
        "app\\victim.txt",
      ]);

      const report = await mirrorProtected(protectedDir, out, generated);

      expect(existsSync(join(root, "outside/victim.txt"))).toBe(true);
      expect(existsSync(join(out, "app/victim.txt"))).toBe(true);
      expect(report.removed).toEqual([]);
      expect(report.refusedRecorded).toHaveLength(6);
    });

    it("deletes nothing through a link, in the output or as the file", async () => {
      await put(root, "outside/victim.txt", "VICTIM");
      await symlink(join(root, "outside"), join(out, "linked"));
      await mkdir(join(out, "app"), { recursive: true });
      await symlink(join(root, "outside/victim.txt"), join(out, "app/victim.txt"));
      await record(["linked/victim.txt", "app/victim.txt"]);

      const report = await mirrorProtected(protectedDir, out, generated);

      expect(existsSync(join(root, "outside/victim.txt"))).toBe(true);
      expect(existsSync(join(out, "app/victim.txt"))).toBe(true);
      expect(report.removed).toEqual([]);
      expect(report.refusedRecorded).toEqual(["app/victim.txt", "linked/victim.txt"]);
    });

    it("refuses a record that is not the shape camis writes", async () => {
      await put(out, PROTECTED_RECORD_PATH, JSON.stringify({ files: [{ path: 1 }] }));
      await expect(mirrorProtected(protectedDir, out, generated)).rejects.toThrow(
        PROTECTED_RECORD_PATH,
      );
    });
  });

  it("copies no link from the protected folder, and names each one it leaves out", async () => {
    await put(root, "outside/secret.txt", "SECRET");
    await put(protectedDir, "app/Hooks/Mine.php", "MINE");
    await symlink(join(root, "outside/secret.txt"), join(protectedDir, "app/Hooks/Linked.php"));
    await symlink(join(root, "outside"), join(protectedDir, "folder"));

    const report = await mirrorProtected(protectedDir, out, generated);

    expect(report.copied).toEqual(["app/Hooks/Mine.php"]);
    expect(report.skippedLinks).toEqual(["app/Hooks/Linked.php", "folder"]);
    expect(existsSync(join(out, "app/Hooks/Linked.php"))).toBe(false);
    expect(existsSync(join(out, "folder"))).toBe(false);
  });
});
