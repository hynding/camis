// `camis fleet`: the deployed instances of one project, described by a fleet manifest (fleet.json).
// `status` asks each for its health report, `doctor` compares what must match across them, and
// `router` writes the Cloudflare Worker that sends each request to the first healthy one.
import { isAbsolute, join, resolve } from "node:path";
import {
  emitRouter,
  fleetDoctor,
  fleetStatus,
  formatFleetStatus,
  parseFleetManifest,
  type FleetManifest,
  type Probe,
} from "@camis/fleet";
import type { Io } from "../io";

export interface FleetOptions {
  probe: Probe;
  /** The fleet token (FLEET_TOKEN), which unlocks the detailed reports doctor compares. */
  token?: string;
  /** Where `router` writes. */
  out?: string;
}

const SUBCOMMANDS = ["status", "doctor", "router"];
const DEFAULT_ROUTER_DIRECTORY = "fleet-router";

const counted = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

const readManifest = async (path: string, io: Io): Promise<FleetManifest | undefined> => {
  let raw: unknown;
  try {
    raw = JSON.parse(await io.readFile(isAbsolute(path) ? path : resolve(io.cwd, path)));
  } catch (error) {
    io.out(`✗ cannot read ${path}: ${(error as Error).message}`);
    return undefined;
  }
  const parsed = parseFleetManifest(raw);
  if (parsed.ok) return parsed.manifest;
  for (const problem of parsed.problems) io.out(`✗ ${problem}`);
  return undefined;
};

const tokenOf = ({ token }: FleetOptions): { token?: string } =>
  token === undefined || token === "" ? {} : { token };

const status = async (manifest: FleetManifest, io: Io, options: FleetOptions): Promise<number> => {
  const found = await fleetStatus(manifest, options.probe, tokenOf(options));
  for (const line of formatFleetStatus(manifest, found)) io.out(line);
  return found.serving !== null && found.writable ? 0 : 1;
};

const doctor = async (manifest: FleetManifest, io: Io, options: FleetOptions): Promise<number> => {
  const found = await fleetStatus(manifest, options.probe, tokenOf(options));
  const problems = fleetDoctor(manifest, found);
  if (problems.length === 0) {
    io.out(`✓ nothing to fix: ${counted(manifest.instances.length, "instance")} agree`);
    return 0;
  }
  for (const { severity, message } of problems) {
    io.out(`${severity === "error" ? "✗" : "!"} ${message}`);
  }
  const errors = problems.filter(({ severity }) => severity === "error").length;
  io.out(`${counted(errors, "error")}, ${counted(problems.length - errors, "warning")}`);
  return errors > 0 ? 1 : 0;
};

const router = async (manifest: FleetManifest, io: Io, options: FleetOptions): Promise<number> => {
  const out = options.out ?? DEFAULT_ROUTER_DIRECTORY;
  const directory = isAbsolute(out) ? out : resolve(io.cwd, out);
  const files = await emitRouter(manifest);
  for (const { path, content } of files) await io.writeFile(join(directory, path), content);
  io.out(
    `✓ wrote the router for ${manifest.router.host} to ${out} (${counted(files.length, "file")})`,
  );
  io.out(`  deploy it:  cd ${out} && npx wrangler deploy`);
  io.out("  optional:   npx wrangler secret put FLEET_TOKEN   (unlocks /_fleet/router)");
  return 0;
};

export const fleetCommand = async (
  subcommand: string,
  manifestPath: string,
  io: Io,
  options: FleetOptions,
): Promise<number> => {
  if (!SUBCOMMANDS.includes(subcommand)) {
    io.out(`✗ fleet takes status, doctor or router, not ${subcommand}`);
    return 1;
  }
  const manifest = await readManifest(manifestPath, io);
  if (manifest === undefined) return 1;
  if (subcommand === "status") return status(manifest, io, options);
  if (subcommand === "doctor") return doctor(manifest, io, options);
  return router(manifest, io, options);
};
