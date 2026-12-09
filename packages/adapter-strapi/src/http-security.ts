import type { CapabilityGap } from "@camis/ir-schema";

/**
 * The Filament target's Strapi API style sends response headers and refuses plain http as CAMIS_*
 * variables say, and throttles its content API. A Strapi project sends what its strapi::security
 * middleware (koa-helmet) is configured with in config/middlewares, and has no throttle on the
 * content API, so the generated project cannot honour those variables.
 */
export const SECURITY_HEADERS_GAP: CapabilityGap = {
  feature: "securityHeaders",
  location: {},
  severity: "downgrade",
  message:
    "a Strapi project sends the response headers its strapi::security middleware is configured with in config/middlewares, with Strapi's defaults: CAMIS_X_CONTENT_TYPE_OPTIONS, CAMIS_REFERRER_POLICY, CAMIS_X_FRAME_OPTIONS, CAMIS_PERMISSIONS_POLICY, CAMIS_CONTENT_SECURITY_POLICY, CAMIS_HSTS_MAX_AGE and CAMIS_FORCE_HTTPS have no counterpart in the generated project, which sends no Permissions-Policy and does not redirect plain http",
};

export const CONTENT_API_THROTTLE_GAP: CapabilityGap = {
  feature: "contentApiThrottle",
  location: {},
  severity: "downgrade",
  message:
    "Strapi does not throttle its content API: CAMIS_REST_THROTTLE_PER_MINUTE and CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE have no counterpart in the generated project",
};
