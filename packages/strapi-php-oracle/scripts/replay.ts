// Replays camis's recorded strapi-php vectors against a strapi-php checkout and writes a summary.
// Each suite gets a fresh oracle (empty database, its own config), as each boot-job step gets a
// fresh camis database. With --record the runners write the expected files instead of comparing.
//
// usage: pnpm --filter @camis/strapi-php-oracle replay --strapi-php <checkout> [--suites a,b]
//          [--out summary.json] [--logs dir] [--port 1337] [--record]
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { ReplaySummary, SuiteResult } from "../src/replay-summary";
import { parseRunnerOutput } from "../src/runner-output";
import { expectedFile, SUITES, VECTOR_FIXTURES, type Suite } from "../src/suites";
import { Helper, startOauthProvider, startSmtpSink, startWebhookReceiver } from "./helpers";
import { buildOracleProject } from "./oracle-project";
import { OracleServer, writeIni } from "./oracle-server";
import { readToolchain } from "./toolchain";

const RUNNER_TIMEOUT_MS = 15 * 60_000;
const filamentScripts = fileURLToPath(new URL("../../adapter-filament/scripts/", import.meta.url));
const hook = `node --no-warnings ${fileURLToPath(new URL("oracle-hook.mjs", import.meta.url))}`;

const { values } = parseArgs({
  options: {
    "strapi-php": { type: "string" },
    suites: { type: "string" },
    out: { type: "string", default: "strapi-php-replay.json" },
    port: { type: "string", default: "1337" },
    record: { type: "boolean", default: false },
    logs: { type: "string" },
  },
});
if (values["strapi-php"] === undefined) {
  console.error(
    "usage: replay.ts --strapi-php <checkout> [--suites a,b] [--out f] [--port n] [--record]",
  );
  process.exit(2);
}
const strapiPhp = resolve(values["strapi-php"]);
const wanted = values.suites?.split(",");
const suites = wanted === undefined ? SUITES : SUITES.filter((s) => wanted.includes(s.name));
const workDir =
  values.logs === undefined
    ? mkdtempSync(join(tmpdir(), "strapi-php-oracle-"))
    : resolve(values.logs);
mkdirSync(workDir, { recursive: true });

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: strapiPhp, encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const version =
  (JSON.parse(readFileSync(join(strapiPhp, "composer.json"), "utf8")) as { version?: string })
    .version ?? "unknown";

const runnerCommand = (suite: Suite, server: OracleServer, token: string): string[] => {
  const vectors = join(VECTOR_FIXTURES, suite.vectors);
  const expected = join(VECTOR_FIXTURES, expectedFile(suite));
  const record = values.record ? ["--record"] : [];
  const api = `${server.origin}/api`;
  switch (suite.runner) {
    case "rest":
      return ["bash", join(filamentScripts, "strapi-rest-vectors.sh"), api, token, vectors];
    case "populate":
      return [
        "node",
        join(filamentScripts, "strapi-populate-vectors.mjs"),
        api,
        "--token",
        token,
        "--vectors",
        vectors,
        "--expected",
        expected,
        ...record,
      ];
    case "auth":
      return [
        "node",
        join(filamentScripts, "strapi-auth-vectors.mjs"),
        suite.base === "origin" ? server.origin : api,
        "--hook",
        hook,
        "--vectors",
        vectors,
        "--expected",
        expected,
        ...record,
      ];
    case "mcp":
      return [
        "node",
        join(filamentScripts, "strapi-mcp-vectors.mjs"),
        server.origin,
        "--vectors",
        vectors,
        "--expected",
        expected,
        values.record ? "--record" : "--oracle",
      ];
  }
};

const USER_GRANTS = ["find", "findOne", "count"].map((a) => `plugin::users-permissions.user.${a}`);

/** Brings a fresh oracle up as the suite was recorded; returns the API token its runner uses. */
const setUp = async (
  suite: Suite,
  server: OracleServer,
): Promise<{ token: string; jwt: string }> => {
  await server.prepare(suite);
  if (suite.archive !== undefined) server.import(join(VECTOR_FIXTURES, suite.archive));
  if (suite.sql !== undefined) server.runSql(join(VECTOR_FIXTURES, suite.sql));
  await server.start(join(workDir, `${suite.name}.oracle.log`));
  // The MCP suite registers the first admin itself.
  if (suite.runner === "mcp") return { token: "", jwt: "" };
  const jwt = await server.admin();
  for (const code of suite.locales ?? []) await server.addLocale(jwt, code);
  const grant = (role: string, actions: string[]): void =>
    void execFileSync("sh", ["-c", `${hook} role ${role} ${actions.join(" ")}`], {
      env: hookEnv(server, jwt),
    });
  if (suite.userGrants === true) grant("authenticated", USER_GRANTS);
  if (suite.publicGrants !== undefined) grant("public", suite.publicGrants);
  const token =
    suite.tokenActions === undefined
      ? await server.fullAccessToken(jwt)
      : execFileSync(
          "sh",
          ["-c", `${hook} token camis-replay custom ${suite.tokenActions.join(" ")}`],
          {
            env: hookEnv(server, jwt),
            encoding: "utf8",
          },
        ).trim();
  return { token, jwt };
};

const hookEnv = (server: OracleServer, jwt: string): NodeJS.ProcessEnv => ({
  ...process.env,
  ORACLE_ORIGIN: server.origin,
  ORACLE_ADMIN_JWT: jwt,
  ORACLE_DATABASE: server.database,
});

const runSuite = (suite: Suite, server: OracleServer, token: string, jwt: string): SuiteResult => {
  const [program, ...args] = runnerCommand(suite, server, token) as [string, ...string[]];
  const run = spawnSync(program, args, {
    encoding: "utf8",
    env: hookEnv(server, jwt),
    timeout: RUNNER_TIMEOUT_MS,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  writeFileSync(join(workDir, `${suite.name}.runner.log`), output);
  if (values.record)
    return {
      name: suite.name,
      passed: run.status === 0 ? 1 : 0,
      failed: run.status === 0 ? 0 : 1,
      failures: [],
    };
  return parseRunnerOutput(suite.name, output, run.status ?? -1);
};

const summary: ReplaySummary = {
  commit,
  version,
  toolchain: { php: "unknown", packages: {}, laravel: "unknown", filament: "unknown" },
  oracle: { ok: true },
  suites: [],
};
const helpers: Helper[] = [];
let server: OracleServer | undefined;

/** A step that fails here is the oracle's failure, not strapi-php's behaviour. */
const step = async <T>(name: string, work: () => Promise<T> | T): Promise<T | undefined> => {
  try {
    return await work();
  } catch (error) {
    summary.oracle = {
      ok: false,
      step: name,
      message: (error as Error).message.split("\n").slice(0, 8).join("\n"),
    };
    return undefined;
  }
};

const project = await step("composer install", () => buildOracleProject(strapiPhp));
if (project !== undefined) {
  summary.toolchain = await readToolchain(project);
  const sink = await step("smtp sink", () => startSmtpSink(workDir));
  if (sink !== undefined) helpers.push(sink);
  const needs = new Set(suites.flatMap((s) => s.helpers ?? []));
  const oauth = needs.has("oauth-provider")
    ? await step("OAuth provider", () => startOauthProvider(workDir))
    : undefined;
  if (oauth !== undefined) helpers.push(oauth.helper);
  if (needs.has("webhook-receiver")) {
    const receiver = await step("webhook receiver", () => startWebhookReceiver(workDir));
    if (receiver !== undefined) helpers.push(receiver);
  }
  await writeIni(workDir, oauth?.caBundle);
  server = new OracleServer({ project, port: Number(values.port), iniDir: workDir });
  for (const suite of suites) {
    if (!summary.oracle.ok) break;
    const ready = await step(`boot for ${suite.name}`, () => setUp(suite, server as OracleServer));
    if (ready !== undefined) {
      const result = runSuite(suite, server, ready.token, ready.jwt);
      summary.suites.push(result);
      console.log(
        `${suite.name}: ${result.failed === 0 ? "ok" : `${result.failed} failed`} (${result.passed + result.failed} checks)`,
      );
    }
    await server.stop();
  }
}
for (const helper of helpers) helper.stop();
await server?.stop();

writeFileSync(values.out, `${JSON.stringify(summary, null, 2)}\n`);
const table = [
  `strapi-php ${commit.slice(0, 7)} (${version}), logs in ${workDir}`,
  "",
  "| Suite | Passed | Failed |",
  "| --- | --- | --- |",
  ...summary.suites.map((s) => `| ${s.name} | ${s.passed} | ${s.failed} |`),
  ...(summary.oracle.ok
    ? []
    : ["", `Oracle failed at ${summary.oracle.step}: ${summary.oracle.message}`]),
].join("\n");
console.log(`\n${table}`);
if (process.env.GITHUB_STEP_SUMMARY !== undefined)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
