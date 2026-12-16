// Starts, resets and stops the oracle project on one port, and makes what a suite needs on it: an
// admin, a full-access API token, locales and role grants.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, openSync, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { Suite } from "../src/suites";

export const ORACLE_ADMIN = {
  firstname: "Oracle",
  lastname: "Admin",
  email: "oracle@example.test",
  password: "Oracle-secret1",
};
export const SMTP_SINK_PORT = 2525;
const BOOT_TIMEOUT_MS = 120_000;

// The salts and key the token fixtures were made with (transfer/token-import-vectors.json).
const ENV = {
  HOST: "127.0.0.1",
  APP_KEYS: "camisOracle1,camisOracle2",
  API_TOKEN_SALT: "tobemodified",
  ADMIN_JWT_SECRET: "camis-oracle-admin-jwt-secret",
  TRANSFER_TOKEN_SALT: "tobemodified",
  JWT_SECRET: "camis-oracle-jwt-secret",
  ENCRYPTION_KEY: "tobemodified",
  DATABASE_CLIENT: "sqlite",
  DATABASE_FILENAME: ".tmp/data.db",
  LOG_LEVEL: "error",
};

const PHP_HEADER = "<?php\n\ndeclare(strict_types=1);\n\n";

const phpValue = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(phpValue).join(", ")}]`;
  if (typeof value === "object" && value !== null)
    return `[${Object.entries(value)
      .map(([k, v]) => `'${k}' => ${phpValue(v)}`)
      .join(", ")}]`;
  return typeof value === "string" ? `'${value.replace(/'/g, "\\'")}'` : String(value);
};

/** config/plugins.php for a suite: a raised auth throttle, mail into the sink, its own settings. */
const pluginsConfig = (suite: Suite): string => {
  const usersPermissions: Record<string, unknown> = { ratelimit: { interval: 60000, max: 100000 } };
  if (suite.usersPermissions?.jwtManagement !== undefined)
    usersPermissions.jwtManagement = suite.usersPermissions.jwtManagement;
  if (suite.usersPermissions?.registerAllowedFields !== undefined)
    usersPermissions.register = { allowedFields: suite.usersPermissions.registerAllowedFields };
  const plugins = {
    "users-permissions": { config: usersPermissions },
    email: {
      config: {
        provider: "sendmail",
        providerOptions: { devHost: "127.0.0.1", devPort: SMTP_SINK_PORT },
      },
    },
  };
  return `${PHP_HEADER}return static fn (): array => ${phpValue(plugins)};\n`;
};

export type OracleOptions = { project: string; port: number; iniDir: string };

export class OracleServer {
  private process: ChildProcess | undefined;
  readonly origin: string;

  constructor(private readonly options: OracleOptions) {
    this.origin = `http://127.0.0.1:${options.port}`;
  }

  get database(): string {
    return join(this.options.project, ".tmp/data.db");
  }

  private env(): NodeJS.ProcessEnv {
    // A leading separator keeps PHP's own scan directory and adds ours (opcache, CA bundle), which
    // also reaches the per-request workers `strapi start` spawns.
    return {
      ...process.env,
      ...ENV,
      PORT: String(this.options.port),
      // The runners mask the origin they call; Strapi would otherwise name itself localhost.
      PUBLIC_URL: this.origin,
      PHP_INI_SCAN_DIR: `:${this.options.iniDir}`,
    };
  }

  /** Empties the database and uploads and writes the suite's config; the server must be stopped. */
  async prepare(suite: Suite): Promise<void> {
    await rm(join(this.options.project, ".tmp"), { recursive: true, force: true });
    await rm(join(this.options.project, "public/uploads"), { recursive: true, force: true });
    mkdir(join(this.options.project, "public/uploads"), { recursive: true }, () => {});
    await writeFile(join(this.options.project, "config/plugins.php"), pluginsConfig(suite));
  }

  /** `strapi import` of an archive into the (stopped) oracle, as the fixture's notes say it was made. */
  import(archive: string): void {
    execFileSync("php", ["bin/strapi", "import", "-f", archive, "--force"], {
      cwd: this.options.project,
      env: this.env(),
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  /** Runs a dump on the oracle's database, replacing the tables it creates. */
  runSql(file: string): void {
    const sql = readFileSync(file, "utf8");
    const drops = [...sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?["`]?(\w+)/gi)]
      .map((m) => `DROP TABLE IF EXISTS "${m[1]}";`)
      .join("\n");
    execFileSync(
      "php",
      [
        "-r",
        '$p = new PDO("sqlite:" . $argv[1]); $p->exec(stream_get_contents(STDIN));',
        this.database,
      ],
      {
        input: `${drops}\n${sql}`,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
  }

  async start(log: string): Promise<void> {
    const out = openSync(log, "a");
    this.process = spawn("php", ["bin/strapi", "start"], {
      cwd: this.options.project,
      env: this.env(),
      detached: true,
      stdio: ["ignore", out, out],
    });
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (this.process.exitCode !== null)
        throw new Error(`strapi start exited ${this.process.exitCode}; see ${log}`);
      const healthy = await fetch(`${this.origin}/_health`).then(
        (r) => r.ok,
        () => false,
      );
      if (healthy) return;
      await pause(500);
    }
    throw new Error(
      `no answer on ${this.origin}/_health after ${BOOT_TIMEOUT_MS / 1000}s; see ${log}`,
    );
  }

  async stop(): Promise<void> {
    const pid = this.process?.pid;
    this.process = undefined;
    if (pid === undefined) return;
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      return;
    }
    for (let i = 0; i < 20; i++) {
      try {
        process.kill(-pid, 0);
      } catch {
        return;
      }
      await pause(250);
    }
    process.kill(-pid, "SIGKILL");
  }

  private async post(path: string, body: unknown, jwt?: string): Promise<Record<string, unknown>> {
    const response = await fetch(`${this.origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(jwt === undefined ? {} : { Authorization: `Bearer ${jwt}` }),
      },
      body: JSON.stringify(body),
    });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok)
      throw new Error(`POST ${path} answered ${response.status}: ${JSON.stringify(json)}`);
    return json;
  }

  /** Registers the first admin (or signs it in, after an import) and returns its JWT. */
  async admin(): Promise<string> {
    const data = (body: Record<string, unknown>) =>
      (body.data as { token?: string } | undefined)?.token;
    const registered = await this.post("/admin/register-admin", ORACLE_ADMIN).catch(
      () => undefined,
    );
    const token =
      (registered === undefined ? undefined : data(registered)) ??
      data(
        await this.post("/admin/login", {
          email: ORACLE_ADMIN.email,
          password: ORACLE_ADMIN.password,
        }),
      );
    if (token === undefined) throw new Error("the oracle's admin could not sign in");
    return token;
  }

  async fullAccessToken(jwt: string): Promise<string> {
    const body = await this.post(
      "/admin/api-tokens",
      { name: "camis-replay", type: "full-access", lifespan: null, description: "" },
      jwt,
    );
    return (body.data as { accessKey: string }).accessKey;
  }

  async addLocale(jwt: string, code: string): Promise<void> {
    await this.post("/i18n/locales", { code, name: `French (${code})`, isDefault: false }, jwt);
  }
}

/** A php.ini fragment: no JIT (it segfaults some fresh boots), and the CA bundle when given. */
export const writeIni = async (dir: string, caBundle?: string): Promise<void> => {
  const lines = ["opcache.jit=disable"];
  if (caBundle !== undefined) lines.push(`curl.cainfo=${caBundle}`, `openssl.cafile=${caBundle}`);
  await writeFile(join(dir, "zz-camis-oracle.ini"), `${lines.join("\n")}\n`);
};
