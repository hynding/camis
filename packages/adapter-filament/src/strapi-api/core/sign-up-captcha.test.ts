import { describe, expect, it } from "vitest";
import { filamentAdapter } from "../../generate";
import { catalog } from "../../__fixtures__/catalog";
import { forStrapiApiStyle } from "../../__fixtures__/strapi-api-style";
import { strapiApiBundle } from "../__fixtures__/strapi-api";
import { storageBundle } from "../storage/__fixtures__/storage";
import { emitApiConfig } from "./routes";
import { CAPTCHA_PATH, SIGN_UP_CAPTCHA_PATH } from "./sign-up-captcha";

type Generated = ReturnType<typeof filamentAdapter.generate>;
const content = (result: Generated, path: string): string => {
  const found = result.files.find((f) => f.path === path);
  if (!found) throw new Error(`no generated file at ${path}`);
  return found.content;
};
const routed = (result: Generated, needle: string): string =>
  content(result, "routes/api.php")
    .split("\n")
    .find((line) => line.includes(needle))!;

const style = { projectName: "sitlab", apiStyle: "strapi" } as const;
const laravel = filamentAdapter.generate(strapiApiBundle, { ...style, graphql: true });
const strapi = filamentAdapter.generate(storageBundle, { ...style, storageLayout: "strapi" });
const open = filamentAdapter.generate(forStrapiApiStyle(catalog), style);

// TURNSTILE_SECRET_KEY: a sign-up carries a Cloudflare Turnstile token, off unless it is set.
describe("the sign-up captcha", () => {
  it("is emitted by the Strapi API style on both storage layouts", () => {
    for (const result of [laravel, strapi, open])
      for (const path of [CAPTCHA_PATH, SIGN_UP_CAPTCHA_PATH])
        expect(content(result, path)).toContain("@camis:generated");
  });

  it("reads its secret from the environment, empty unless set", () => {
    for (const layout of ["laravel", "strapi"] as const)
      expect(emitApiConfig(layout)).toContain(
        "'turnstile_secret' => trim((string) env('TURNSTILE_SECRET_KEY', '')),",
      );
  });

  // Cloudflare is asked only for a request whose turn, body type and lack of a session passed.
  it("is the last check of the registration route, after its throttle", () => {
    for (const result of [laravel, open])
      expect(routed(result, "'/auth/local/register'")).toContain(
        "StrapiThrottle::class.':register', StrapiCredentials::class.':guest', CamisSignUpCaptcha::class]",
      );
    expect(routed(strapi, "'/auth/local/register'")).toContain(
      "$authThrottle.',register', CamisSignUpCaptcha::class]",
    );
  });

  it("is asked of no other route", () => {
    for (const result of [laravel, strapi, open])
      expect(content(result, "routes/api.php").split("CamisSignUpCaptcha::class").length - 1).toBe(
        1,
      );
  });

  it("holds GraphQL's register mutation too, which runs no route of its own", () => {
    const plugins = content(laravel, "app/GraphQL/StrapiGraphqlPlugins.php");
    expect(plugins).toMatch(/self::throttle\(\$request, 'register'\);\s+CamisCaptcha::check\(/);
  });

  it("is documented where it is generated, and nowhere else", () => {
    for (const result of [laravel, strapi]) {
      const guide = content(result, "DEPLOY.md");
      expect(guide).toContain("## Sign-up captcha");
      expect(guide).toContain("`TURNSTILE_SECRET_KEY`");
      expect(guide).toContain("`X-Captcha-Token`");
    }
    const other = filamentAdapter.generate(catalog, { projectName: "blog" });
    expect(content(other, "DEPLOY.md")).not.toContain("TURNSTILE_SECRET_KEY");
    expect(other.files.map((f) => f.path)).not.toContain(CAPTCHA_PATH);
  });
});
