import { describe, expect, it } from "vitest";
import { FAILED_QUERIES_PATH } from "./failed-queries";
import { filamentAdapter } from "./generate";
import { strapiApiBundle } from "./strapi-api/__fixtures__/strapi-api";
import { storageBundle } from "./strapi-api/storage/__fixtures__/storage";

// FailedQueryReportsTest runs it. Every layout needs one of its two registrations: the one in
// bootstrap/app.php, ahead of every reporter, or the generated provider's.
describe("a failed query's report", () => {
  it.each([
    ["the default API", strapiApiBundle, {}, "app/Providers/CamisAuthServiceProvider.php"],
    [
      "the Strapi API",
      strapiApiBundle,
      { apiStyle: "strapi" as const },
      "app/Support/CamisBootstrap.php",
    ],
    [
      "the Strapi storage layout",
      storageBundle,
      { apiStyle: "strapi" as const, storageLayout: "strapi" as const },
      "app/Support/CamisBootstrap.php",
    ],
  ])("leaves its values out with %s", (_, bundle, options, registers) => {
    const { files } = filamentAdapter.generate(bundle, { projectName: "app", ...options });
    const content = (path: string): string => files.find((f) => f.path === path)?.content ?? "";
    expect(content(FAILED_QUERIES_PATH)).toContain("@camis:generated");
    expect(content(registers)).toContain("CamisFailedQueries::register(");
    expect(content("DEPLOY.md")).toContain("## Failed queries in the log");
  });
});
