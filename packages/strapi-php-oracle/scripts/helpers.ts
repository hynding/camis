// The servers a suite talks to besides the oracle: the mail sink, the webhook receiver and the
// stand-in OAuth provider. Each runs detached and is stopped with its process group.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { openSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { SMTP_SINK_PORT } from "./oracle-server";

const here = fileURLToPath(new URL(".", import.meta.url));
const filamentScripts = fileURLToPath(new URL("../../adapter-filament/scripts/", import.meta.url));

// Where the system keeps its trusted roots (Debian/Ubuntu, then Red Hat).
const SYSTEM_CA_BUNDLES = [
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
];

export class Helper {
  private constructor(private readonly child: ChildProcess) {}

  static async start(
    name: string,
    command: string[],
    log: string,
    ready: () => Promise<boolean>,
  ): Promise<Helper> {
    const out = openSync(log, "a");
    const [program, ...args] = command as [string, ...string[]];
    const child = spawn(program, args, { detached: true, stdio: ["ignore", out, out] });
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw new Error(`${name} exited ${child.exitCode}; see ${log}`);
      if (await ready()) return new Helper(child);
      await pause(500);
    }
    throw new Error(`${name} did not come up; see ${log}`);
  }

  stop(): void {
    if (this.child.pid === undefined) return;
    try {
      process.kill(-this.child.pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
}

const listening = (port: number) => (): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

export const startSmtpSink = (logDir: string): Promise<Helper> =>
  Helper.start(
    "smtp sink",
    ["node", join(here, "smtp-sink.mjs"), String(SMTP_SINK_PORT)],
    join(logDir, "smtp-sink.log"),
    listening(SMTP_SINK_PORT),
  );

export const startWebhookReceiver = (logDir: string): Promise<Helper> =>
  Helper.start(
    "webhook receiver",
    ["node", join(filamentScripts, "webhook-receiver.mjs")],
    join(logDir, "webhook-receiver.log"),
    listening(9555),
  );

/**
 * The stand-in OAuth provider on :9443 with a certificate made now (it lasts two days), and a CA
 * bundle — the system's roots plus that certificate — for the oracle's PHP to verify it with.
 */
export const startOauthProvider = async (
  workDir: string,
): Promise<{ helper: Helper; caBundle: string }> => {
  const certDir = join(workDir, "oauth");
  execFileSync("bash", [join(filamentScripts, "fake-oauth-cert.sh"), certDir], {
    stdio: "inherit",
  });
  const cert = join(certDir, "fake-oauth.crt");
  const system = SYSTEM_CA_BUNDLES.map((file) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return "";
    }
  }).join("");
  const caBundle = join(certDir, "ca-bundle.crt");
  writeFileSync(caBundle, `${system}\n${readFileSync(cert, "utf8")}`);
  const helper = await Helper.start(
    "OAuth provider",
    [
      "node",
      join(filamentScripts, "fake-oauth-provider.mjs"),
      "--cert",
      cert,
      "--key",
      join(certDir, "fake-oauth.key"),
    ],
    join(workDir, "oauth-provider.log"),
    listening(9443),
  );
  return { helper, caBundle };
};
