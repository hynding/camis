import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { filamentAdapter } from "../../generate";
import { catalog } from "../../__fixtures__/catalog";
import { strapiApiBundle } from "../__fixtures__/strapi-api";
import { storageBundle } from "../storage/__fixtures__/storage";
import {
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
    for (const php of [emitCamisSecurityHeaders(), emitCamisForceHttps(), emitHttpSecurityConfig()])
      expect(php).toContain("@camis:generated");
  });

  // An application's or an endpoint's own value wins: a hand-written route may frame itself.
  it("never overwrite a header the answer already has", () => {
    expect(emitCamisSecurityHeaders()).toContain("$response->headers->has($name)");
  });

  // The admin panel's pages need their own scripts and styles; only a JSON answer gets the policy.
  it("send the content security policy on JSON answers only", () => {
    const php = emitCamisSecurityHeaders();
    expect(php).toContain(`        if (self::isJson($response)) {
            $headers['Content-Security-Policy'] = config('camis-http.json_content_security_policy');
        }`);
    expect(php).toContain(
      "preg_match('#^application/([\\w.+-]+\\+)?json\\s*(;|$)#i', (string) $response->headers->get('Content-Type'))",
    );
  });

  // PHP refuses to send a header with a line break inside it or a NUL anywhere, which would make
  // every answer a 500; such a value from the environment, a trailing line break included, is
  // treated as empty. ProductionSettingsTest.php runs it.
  it("send no header whose value holds a line break or a NUL", () => {
    expect(emitCamisSecurityHeaders()).toContain('strpbrk($value, "\\r\\n\\0") === false');
  });

  it("send Strict-Transport-Security only over https", () => {
    expect(emitCamisSecurityHeaders()).toContain("$request->isSecure()");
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
