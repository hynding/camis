import type { CapabilityGap } from "@camis/ir-schema";

/**
 * The Filament target's Strapi API style sends response headers and refuses plain http as CAMIS_*
 * variables say, and throttles its content API. The generated config/middlewares sets
 * strapi::security (koa-helmet) from the variables helmet has a header for; the rest have none.
 */
export const SECURITY_HEADERS_GAP: CapabilityGap = {
  feature: "securityHeaders",
  location: {},
  severity: "downgrade",
  message:
    "config/middlewares sets strapi::security from CAMIS_X_CONTENT_TYPE_OPTIONS, CAMIS_REFERRER_POLICY, CAMIS_X_FRAME_OPTIONS and CAMIS_HSTS_MAX_AGE (with its subdomain and preload switches), and lists no strapi::poweredBy; CAMIS_PERMISSIONS_POLICY, CAMIS_CONTENT_SECURITY_POLICY, CAMIS_PAGE_CONTENT_SECURITY_POLICY and CAMIS_FORCE_HTTPS have no counterpart in the generated project, which sends no Permissions-Policy, keeps strapi::security's own Content-Security-Policy on every answer and does not redirect plain http",
};

export const CONTENT_API_THROTTLE_GAP: CapabilityGap = {
  feature: "contentApiThrottle",
  location: {},
  severity: "downgrade",
  message:
    "Strapi does not throttle its content API: CAMIS_REST_THROTTLE_PER_MINUTE and CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE have no counterpart in the generated project",
};
