import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { materialize, mirrorProtected, protectedFiles } from "@camis/adapter-kernel";
import type { Io } from "./io";
import { run } from "./run";

const io: Io = {
  readFile: (p) => readFile(p, "utf8"),
  writeFile: async (p, c) => {
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, c);
  },
  materialize,
  mirror: mirrorProtected,
  protectedFiles,
  makeDir: async (p) => {
    await mkdir(p, { recursive: true });
  },
  list: (dir) => readdir(dir),
  remove: (p) => rm(p),
  exec: (cmd, args, cwd, env) =>
    new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
      child.on("error", rejectPromise);
      child.on("close", (code) => resolvePromise(code ?? 1));
    }),
  capture: (cmd, args, cwd) =>
    new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "inherit"] });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.on("error", rejectPromise);
      child.on("close", (code) => resolvePromise({ code: code ?? 1, stdout }));
    }),
  out: (l) => process.stdout.write(`${l}\n`),
  cwd: process.cwd(),
};

run(process.argv.slice(2), io).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`camis: ${(err as Error).message}\n`);
    process.exit(1);
  },
);
