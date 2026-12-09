import { runtimePhp } from "../../runtime-php";

/** The content API's throttle (CAMIS_REST_THROTTLE_PER_MINUTE), counted by StrapiRateLimits. */
export const REST_THROTTLE_PATH = "app/Http/Middleware/StrapiRestThrottle.php";

export const emitStrapiRestThrottle = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/StrapiRestThrottle.php", import.meta.url));
