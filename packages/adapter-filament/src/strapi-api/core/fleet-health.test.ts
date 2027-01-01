import { describe, expect, it } from "vitest";
import { filamentAdapter } from "../../generate";
import { runtimePhp } from "../../runtime-php";
import { strapiApiBundle } from "../__fixtures__/strapi-api";
import { storageBundle } from "../storage/__fixtures__/storage";
import { FLEET_CONFIG_PATH, FLEET_HEALTH_PATH } from "./fleet-health";

const layouts = () => [
  filamentAdapter.generate(strapiApiBundle, { projectName: "oyl", apiStyle: "strapi" }),
  filamentAdapter.generate(storageBundle, {
    projectName: "oyl",
    apiStyle: "strapi",
    storageLayout: "strapi",
  }),
];

describe("the fleet health report on the Strapi API style", () => {
  it("is emitted on both storage layouts, as the PHP files the generator copies", () => {
    for (const result of layouts()) {
      const content = (path: string): string | undefined =>
        result.files.find((file) => file.path === path)?.content;
      expect(content(FLEET_HEALTH_PATH)).toBe(
        runtimePhp(new URL(`./php/${FLEET_HEALTH_PATH}`, import.meta.url)),
      );
      expect(content(FLEET_CONFIG_PATH)).toBe(
        runtimePhp(new URL(`./php/${FLEET_CONFIG_PATH}`, import.meta.url)),
      );
    }
  });

  it("is routed ahead of every credential check: its bearer is the fleet token, not an API token", () => {
    for (const result of layouts()) {
      const routes = result.files.find((file) => file.path === "routes/api.php")!.content;
      const route = "Route::get('/_fleet/health', \\App\\Http\\Controllers\\FleetHealth::class);";
      expect(routes).toContain(route);
      expect(routes.indexOf(route)).toBeLessThan(routes.indexOf("Route::middleware("));
    }
  });
});
