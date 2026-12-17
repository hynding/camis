import type { GeneratedFile } from "@camis/adapter-kernel";
import { runtimePhp } from "../../runtime-php";

/**
 * The response headers every answer carries and the https-only switch (CAMIS_FORCE_HTTPS), which
 * bootstrap/app.php registers (camis scaffold's patchBootstrapHttpSecurity and patchBootstrapEarly):
 * the same on both storage layouts, read from config/camis-http.php. CamisBootstrap also turns
 * debug off outside a development environment before any provider registers.
 */
export const SECURITY_HEADERS_PATH = "app/Http/Middleware/CamisSecurityHeaders.php";
export const FORCE_HTTPS_PATH = "app/Http/Middleware/CamisForceHttps.php";
export const HTTP_SECURITY_CONFIG_PATH = "config/camis-http.php";
export const REQUEST_BODY_PATH = "app/Http/Middleware/CamisRequestBody.php";
export const USER_INI_PATH = "public/.user.ini";
export const BOOTSTRAP_PATH = "app/Support/CamisBootstrap.php";

/**
 * PHP-FPM and CGI read public/.user.ini: PHP's own multipart parser keeps only the last of a
 * repeated field, so the body is left to CamisRequestBody, which keeps every file of an upload
 * that sends several under one name, as Strapi does.
 */
export const USER_INI = `; camis: PHP-FPM and CGI read this file. It leaves POST bodies to CamisRequestBody, which keeps
; every file of an upload that sends several under one name, as Strapi does; PHP's own parser keeps
; only the last of them.
enable_post_data_reading = Off
`;

export const emitCamisSecurityHeaders = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/CamisSecurityHeaders.php", import.meta.url));

export const emitCamisForceHttps = (): string =>
  runtimePhp(new URL("./php/app/Http/Middleware/CamisForceHttps.php", import.meta.url));

export const emitCamisBootstrap = (): string =>
  runtimePhp(new URL("./php/app/Support/CamisBootstrap.php", import.meta.url));

export const emitHttpSecurityConfig = (): string =>
  runtimePhp(new URL("./php/config/camis-http.php", import.meta.url));

export const httpSecurityFiles = (): GeneratedFile[] => [
  { path: SECURITY_HEADERS_PATH, content: emitCamisSecurityHeaders() },
  { path: FORCE_HTTPS_PATH, content: emitCamisForceHttps() },
  { path: HTTP_SECURITY_CONFIG_PATH, content: emitHttpSecurityConfig() },
  { path: BOOTSTRAP_PATH, content: emitCamisBootstrap() },
  {
    path: REQUEST_BODY_PATH,
    content: runtimePhp(new URL("./php/app/Http/Middleware/CamisRequestBody.php", import.meta.url)),
  },
  { path: USER_INI_PATH, content: USER_INI },
];
