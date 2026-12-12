import { describe, expect, it } from "vitest";
import { isRuntimeFile } from "./runtime-files";

describe("isRuntimeFile", () => {
  it.each([
    "packages/core/core/src/middlewares/cors.php",
    "packages/plugins/users-permissions/server/src/controllers/auth.php",
    "packages/core/database/composer.json",
    "composer.json",
    "composer.lock",
  ])("counts %s, which changes what strapi-php answers", (path) => {
    expect(isRuntimeFile(path)).toBe(true);
  });

  it.each([
    "docs/README.md",
    "packages/core/core/README.md",
    "packages/core/core/tests/CorsTest.php",
    "tests/api/core/strapi/api/basic.test.api.js",
    "tests/php/smoke.php",
    ".github/workflows/ci.yml",
    "scripts/parity-map.php",
    "parity.json",
    "packages/core/admin/admin/src/pages/App.tsx",
  ])("leaves out %s, which cannot change an API answer", (path) => {
    expect(isRuntimeFile(path)).toBe(false);
  });
});
