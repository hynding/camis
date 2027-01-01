import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "../../runtime-php";

/**
 * The fleet's health report (`camis fleet`): the same on both storage layouts, answered at
 * /api/_fleet/health once the deployment names its place in a fleet (config/camis-fleet.php).
 */
export const FLEET_HEALTH_PATH = "app/Http/Controllers/FleetHealth.php";
export const FLEET_CONFIG_PATH = "config/camis-fleet.php";

/** Ahead of the credential middlewares: the report's bearer is the fleet token, not an API token. */
export const FLEET_HEALTH_ROUTE = `// The fleet's health report (camis fleet), not found until FLEET_INSTANCE and FLEET_GROUP are set.
// It sits ahead of every credential check: its bearer is the fleet token, not an API token.
Route::get('/_fleet/health', \\App\\Http\\Controllers\\FleetHealth::class);`;

export const fleetHealthFiles = (): GeneratedFile[] => [
  {
    path: FLEET_HEALTH_PATH,
    content: runtimePhp(new URL(`./php/${FLEET_HEALTH_PATH}`, import.meta.url)),
  },
  {
    path: FLEET_CONFIG_PATH,
    content: runtimePhp(new URL(`./php/${FLEET_CONFIG_PATH}`, import.meta.url)),
  },
];
