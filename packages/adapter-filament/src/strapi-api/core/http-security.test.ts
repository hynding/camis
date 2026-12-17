import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { filamentAdapter } from "../../generate";
import { catalog } from "../../__fixtures__/catalog";
import { strapiApiBundle } from "../__fixtures__/strapi-api";
import { storageBundle } from "../storage/__fixtures__/storage";
import {
  BOOTSTRAP_PATH,
  emitCamisBootstrap,
  emitCamisForceHttps,
  emitCamisSecurityHeaders,
  emitHttpSecurityConfig,
  FORCE_HTTPS_PATH,
  HTTP_SECURITY_CONFIG_PATH,
  SECURITY_HEADERS_PATH,
} from "./http-security";

const hasPhp = (): boolean => {
  try {
    execFileSync("php", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

const paths = (result: ReturnType<typeof filamentAdapter.generate>): string[] =>
  result.files.map((f) => f.path);

describe("the response headers and https on the Strapi API style", () => {
  it("are emitted on both storage layouts", () => {
    for (const result of [
      filamentAdapter.generate(strapiApiBundle, { projectName: "oyl", apiStyle: "strapi" }),
      filamentAdapter.generate(storageBundle, {
        projectName: "oyl",
        apiStyle: "strapi",
        storageLayout: "strapi",
      }),
    ]) {
      expect(paths(result)).toEqual(
        expect.arrayContaining([
          SECURITY_HEADERS_PATH,
          FORCE_HTTPS_PATH,
          HTTP_SECURITY_CONFIG_PATH,
          BOOTSTRAP_PATH,
        ]),
      );
      const file = result.files.find((f) => f.path === SECURITY_HEADERS_PATH)!;
      expect(file.content).toBe(emitCamisSecurityHeaders());
    }
  });

  it("are not emitted on the Laravel API style", () => {
    expect(paths(filamentAdapter.generate(catalog, { projectName: "blog" }))).not.toContain(
      SECURITY_HEADERS_PATH,
    );
  });

  it("carry the generated marker", () => {
    for (const php of [
      emitCamisSecurityHeaders(),
      emitCamisForceHttps(),
      emitHttpSecurityConfig(),
      emitCamisBootstrap(),
    ])
      expect(php).toContain("@camis:generated");
  });

  // An application's or an endpoint's own value wins: a hand-written route may frame itself.
  it("never overwrite a header the answer already has", () => {
    expect(emitCamisSecurityHeaders()).toContain("$response->headers->has($name)");
  });

  // A JSON answer loads nothing; an HTML page (the admin panel's, an error page) keeps its own
  // scripts and styles but frames nothing in, is framed by nothing, posts forms only to its own
  // origin and loads no plugin. Any other answer (a file, a download) is left to its own type.
  it("send the JSON policy on JSON answers and the page policy on HTML ones", () => {
    const php = emitCamisSecurityHeaders();
    expect(php).toContain(
      "preg_match('#^application/([\\w.+-]+\\+)?json\\s*(;|$)#i', (string) $response->headers->get('Content-Type'))",
    );
    expect(php).toContain("config('camis-http.json_content_security_policy')");
    expect(php).toContain("config('camis-http.page_content_security_policy')");
  });

  // PHP refuses to send a header with a line break inside it or a NUL anywhere, which would make
  // every answer a 500; such a value from the environment, a trailing line break included, is
  // treated as empty. ProductionSettingsTest.php runs it.
  it("send no header whose value holds a line break or a NUL", () => {
    expect(emitCamisSecurityHeaders()).toContain('strpbrk($value, "\\r\\n\\0") === false');
  });

  // A browser ignores it over plain http (RFC 6797 section 8.1), so it is sent on every answer
  // once its max age is set: an app behind a proxy that ends TLS sees plain http.
  it("send Strict-Transport-Security on every answer, whatever the scheme the app sees", () => {
    expect(emitCamisSecurityHeaders()).not.toContain("isSecure()");
  });

  // Every answer: Laravel's own (a preflight, a missing route), the admin panel's and a failure
  // while the providers boot. Listened for from bootstrap/app.php, before any provider registers.
  it("are put on every answer by a RequestHandled listener CamisBootstrap adds", () => {
    const php = emitCamisBootstrap();
    expect(php).toContain("RequestHandled::class");
    expect(php).toContain("CamisSecurityHeaders::apply(");
    expect(php).toContain("afterBootstrapping(LoadConfiguration::class");
  });

  // Their rows live in tables a camis app never makes, so the lookup failed with a 500 for anyone.
  it("answer Filament's export and import downloads 404, under Filament's route names", () => {
    const php = emitCamisBootstrap();
    expect(php).toContain("'filament.exports.download' => '/exports/{export}/download',");
    expect(php).toContain(
      "'filament.imports.failed-rows.download' => '/imports/{import}/failed-rows/download',",
    );
    expect(php).toContain("static fn () => abort(404)");
  });

  it("CamisBootstrap golden", async () => {
    await expect(emitCamisBootstrap()).toMatchFileSnapshot(
      "../__golden__/strapi-api/CamisBootstrap.php",
    );
  });

  it("CamisSecurityHeaders golden", async () => {
    await expect(emitCamisSecurityHeaders()).toMatchFileSnapshot(
      "../__golden__/strapi-api/CamisSecurityHeaders.php",
    );
  });

  it("redirect a read over plain http with 308 and refuse a write in Strapi's error body", () => {
    const php = emitCamisForceHttps();
    expect(php).toContain("308");
    expect(php).toContain("'ForbiddenError'");
    expect(php).toContain("URL::forceScheme('https')");
  });

  it("config golden", async () => {
    await expect(emitHttpSecurityConfig()).toMatchFileSnapshot(
      "../__golden__/strapi-api/config.camis-http.php",
    );
  });
});

// The config evaluated by PHP with an env() that reads as Laravel's does.
describe.runIf(hasPhp())("config/camis-http.php evaluated", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "camis-http-"));
    writeFileSync(join(dir, "camis-http.php"), emitHttpSecurityConfig());
    writeFileSync(
      join(dir, "run.php"),
      `<?php
function env(string $key, mixed $default = null): mixed
{
    $value = getenv($key);
    if ($value === false) {
        return $default;
    }
    return match (strtolower($value)) {
        'true', '(true)' => true,
        'false', '(false)' => false,
        'null', '(null)' => null,
        'empty', '(empty)' => '',
        default => $value,
    };
}
echo json_encode(require __DIR__.'/camis-http.php');
`,
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  interface Config {
    force_https: boolean;
    headers: Record<string, string | null>;
    json_content_security_policy: string;
    page_content_security_policy: string;
    hsts: { max_age: number; include_subdomains: boolean; preload: boolean };
  }
  const evaluate = (env: Record<string, string>): Config => {
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("CAMIS_")),
    );
    return JSON.parse(
      execFileSync("php", [join(dir, "run.php")], { env: { ...clean, ...env }, encoding: "utf8" }),
    ) as Config;
  };

  it("sends conservative headers by default, and no HSTS nor redirect", () => {
    const config = evaluate({});
    expect(config.headers).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Permissions-Policy":
        "accelerometer=(), ambient-light-sensor=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
    });
    expect(config.hsts).toEqual({ max_age: 0, include_subdomains: false, preload: false });
    expect(config.force_https).toBe(false);
    expect(config.json_content_security_policy).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(config.page_content_security_policy).toBe(
      "base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
    );
  });

  it("takes each header from its variable, an empty one turning it off", () => {
    const config = evaluate({
      CAMIS_REFERRER_POLICY: "strict-origin-when-cross-origin",
      CAMIS_X_FRAME_OPTIONS: "",
      CAMIS_X_CONTENT_TYPE_OPTIONS: "",
      CAMIS_PERMISSIONS_POLICY: "",
    });
    expect(config.headers).toEqual({
      "X-Content-Type-Options": "",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Frame-Options": "",
      "Permissions-Policy": "",
    });
    expect(evaluate({ CAMIS_CONTENT_SECURITY_POLICY: "" }).json_content_security_policy).toBe("");
    expect(evaluate({ CAMIS_PAGE_CONTENT_SECURITY_POLICY: "" }).page_content_security_policy).toBe(
      "",
    );
  });

  it("turns HSTS and the https redirect on by their variables, subdomains and preload only when asked", () => {
    const config = evaluate({
      CAMIS_HSTS_MAX_AGE: "31536000",
      CAMIS_HSTS_INCLUDE_SUBDOMAINS: "true",
      CAMIS_FORCE_HTTPS: "true",
    });
    expect(config.hsts).toEqual({ max_age: 31536000, include_subdomains: true, preload: false });
    expect(config.force_https).toBe(true);
    expect(evaluate({ CAMIS_HSTS_MAX_AGE: "soon" }).hsts.max_age).toBe(0);
  });
});

// A port no other process holds, unless CAMIS_PHP_SERVE_PORT names one.
const freePort = async (): Promise<number> => {
  if (process.env.CAMIS_PHP_SERVE_PORT !== undefined)
    return Number(process.env.CAMIS_PHP_SERVE_PORT);
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  if (address === null || typeof address === "string") throw new Error("no free port");
  return address.port;
};

// An answer PHP sends before Laravel can (a failure while the app is made, a fatal error) has the
// headers CamisBootstrap sends as bootstrap/app.php hands it the app, and no X-Powered-By.
describe.runIf(hasPhp())("the headers sent before the app answers", () => {
  let PORT = 0;
  let dir = "";
  let server: ChildProcess | undefined;
  beforeAll(async () => {
    PORT = await freePort();
    dir = mkdtempSync(join(tmpdir(), "camis-early-"));
    writeFileSync(join(dir, "CamisBootstrap.php"), emitCamisBootstrap());
    writeFileSync(
      join(dir, "index.php"),
      `<?php
require __DIR__.'/CamisBootstrap.php';
\\App\\Support\\CamisBootstrap::sendBeforeTheApp();
http_response_code(500);
echo 'failed before the app';
`,
    );
    server = spawn(
      "php",
      ["-d", "expose_php=On", "-S", `127.0.0.1:${PORT}`, join(dir, "index.php")],
      {
        stdio: "ignore",
      },
    );
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        await fetch(`http://127.0.0.1:${PORT}/`);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  });
  afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it("are the conservative headers and the JSON policy, without X-Powered-By", async () => {
    const response = await fetch(`http://127.0.0.1:${PORT}/admin`);
    expect(response.status).toBe(500);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(response.headers.get("x-powered-by")).toBeNull();
  });
});
