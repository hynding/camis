import { describe, expect, it } from "vitest";
import { filamentAdapter } from "../../generate";
import { catalog } from "../../__fixtures__/catalog";
import { forStrapiApiStyle } from "../../__fixtures__/strapi-api-style";
import { strapiApiBundle } from "../__fixtures__/strapi-api";
import { authorRoleBundle } from "../__fixtures__/author-role";
import { storageBundle } from "../storage/__fixtures__/storage";
import { emitApiConfig } from "../core/routes";
import { emitStrapiRateLimits } from "./users-permissions";
import { emitStrapiRestThrottle, REST_THROTTLE_PATH } from "./rest-throttle";

const generate = (bundle: Parameters<typeof filamentAdapter.generate>[0], graphql = false) =>
  filamentAdapter.generate(bundle, { projectName: "oyl", apiStyle: "strapi", graphql });
const content = (result: ReturnType<typeof generate>, path: string): string =>
  result.files.find((f) => f.path === path)!.content;

// CAMIS_REST_THROTTLE_PER_MINUTE: a bucket per client address for the content API, off unless set,
// so a project that does not set it answers as before.
describe("the content API throttle", () => {
  const secured = generate(strapiApiBundle, true);
  const routes = content(secured, "routes/api.php");
  const lines = routes.split("\n");
  const line = (needle: string): string => lines.find((l) => l.includes(needle))!;

  it("is off unless its variables are set, and never counts below 0", () => {
    const config = emitApiConfig();
    expect(config).toContain(
      "'throttle_per_minute' => max(0, (int) env('CAMIS_REST_THROTTLE_PER_MINUTE', 0)),",
    );
    expect(config).toContain(
      "'token_throttle_per_minute' => max(0, (int) env('CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE', 0)),",
    );
  });

  it("is emitted with the Strapi API style over Laravel storage", () => {
    expect(content(secured, REST_THROTTLE_PATH)).toBe(emitStrapiRestThrottle());
    expect(emitStrapiRestThrottle()).toContain("@camis:generated");
  });

  it("guards the content routes, the users and roles reads and the plugin services", () => {
    expect(routes).toContain("use App\\Http\\Middleware\\StrapiRestThrottle;");
    expect(
      line("Route::middleware([StrapiRestThrottle::class, StrapiCredentials::class.':required'"),
    ).toBeDefined();
    const optional = lines.filter((l) =>
      l.includes(
        "Route::middleware([StrapiRestThrottle::class, StrapiCredentials::class.':optional', StrapiActiveUser::class])",
      ),
    );
    // The roles' routes and the plugin services (locales, email).
    expect(optional.length).toBeGreaterThanOrEqual(2);
  });

  it("leaves the credential routes to their own throttles", () => {
    for (const route of ["'/auth/local'", "'/auth/local/register'", "'/auth/forgot-password'"])
      expect(line(route)).not.toContain("StrapiRestThrottle");
    expect(line("Route::middleware([StrapiEncryptCookies::class")).not.toContain(
      "StrapiRestThrottle",
    );
  });

  // A password change and an account's deletion share the session's group but are counted per
  // account already: they take no second turn.
  it("skips a route that has a credential throttle of its own", () => {
    const php = emitStrapiRestThrottle();
    expect(php).toContain(`        if (! self::throttledOnItsOwn($request)) {
            StrapiRateLimits::refuseContent($request);
        }`);
    expect(php).toContain("str_starts_with($middleware, StrapiThrottle::class.':')");
  });

  it("guards a project without roles, and the routes Strapi opens with auth false", () => {
    const open = content(generate(forStrapiApiStyle(catalog)), "routes/api.php");
    expect(open).toContain(
      "Route::middleware([StrapiRestThrottle::class])->group(function (): void {",
    );
    const opened = content(generate(authorRoleBundle), "routes/api.php");
    expect(opened).toContain(
      "Route::middleware([StrapiPublicRoute::class, StrapiRestThrottle::class])->group(function (): void {",
    );
  });

  it("guards GraphQL with the same bucket, after the API token is read", () => {
    expect(content(secured, "routes/graphql.php")).toContain(
      "StrapiApiToken::class, StrapiRestThrottle::class, StrapiCredentials::class.':optional'",
    );
  });

  it("counts an API token in a bucket of its own, at its own rate, and none while that is 0", () => {
    const limits = emitStrapiRateLimits();
    expect(limits).toContain("public static function refuseContent(Request $request): void");
    expect(limits).toContain("'camis.rest.throttle_per_minute'");
    expect(limits).toContain("'camis.rest.token_throttle_per_minute'");
    expect(limits).toContain("StrapiApiTokens::current()");
  });

  it("is reported as a gap on the Strapi storage layout, which has no such throttle", () => {
    const storage = filamentAdapter.generate(storageBundle, {
      projectName: "oyl",
      apiStyle: "strapi",
      storageLayout: "strapi",
    });
    expect(storage.files.map((f) => f.path)).not.toContain(REST_THROTTLE_PATH);
    expect(content(storage, "routes/api.php")).not.toContain("StrapiRestThrottle");
    const gap = storage.gaps.gaps.find((g) => g.feature === "contentApiThrottle");
    expect(gap?.severity).toBe("downgrade");
    expect(gap?.message).toContain("CAMIS_REST_THROTTLE_PER_MINUTE");
  });
});
