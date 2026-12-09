import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "../../runtime-php";

/**
 * The response headers every API answer carries and the https-only switch (CAMIS_FORCE_HTTPS),
 * which bootstrap/app.php registers (camis scaffold's patchBootstrapHttpSecurity): the same on
 * both storage layouts, read from config/camis-http.php.
 */
export const SECURITY_HEADERS_PATH = "app/Http/Middleware/CamisSecurityHeaders.php";
export const FORCE_HTTPS_PATH = "app/Http/Middleware/CamisForceHttps.php";
export const HTTP_SECURITY_CONFIG_PATH = "config/camis-http.php";

export const emitCamisSecurityHeaders = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/CamisSecurityHeaders.php", import.meta.url));

export const emitCamisForceHttps = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/CamisForceHttps.php", import.meta.url));

export const emitHttpSecurityConfig = (): string =>
  runtimePhp(new URL("./php/config/camis-http.php", import.meta.url));

export const httpSecurityFiles = (): GeneratedFile[] => [
  { path: SECURITY_HEADERS_PATH, content: emitCamisSecurityHeaders() },
  { path: FORCE_HTTPS_PATH, content: emitCamisForceHttps() },
  { path: HTTP_SECURITY_CONFIG_PATH, content: emitHttpSecurityConfig() },
];
