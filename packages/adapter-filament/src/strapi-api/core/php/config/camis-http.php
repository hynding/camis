<?php

declare(strict_types=1);

/*
 * The response headers the API sends and whether it is served over https alone
 * (App\Http\Middleware\CamisSecurityHeaders and CamisForceHttps). Every header is read from its
 * variable, an empty one turning that header off; a header an answer already has is kept.
 *
 *   CAMIS_X_CONTENT_TYPE_OPTIONS   default nosniff
 *   CAMIS_REFERRER_POLICY          default no-referrer
 *   CAMIS_X_FRAME_OPTIONS          default DENY
 *   CAMIS_PERMISSIONS_POLICY       default: no sensor, camera, microphone, geolocation, payment or usb
 *   CAMIS_CONTENT_SECURITY_POLICY  default default-src 'none'; frame-ancestors 'none' (JSON answers only)
 *   CAMIS_HSTS_MAX_AGE             default 0: no Strict-Transport-Security; above 0, sent over https
 *   CAMIS_HSTS_INCLUDE_SUBDOMAINS, CAMIS_HSTS_PRELOAD  default false: each an explicit opt-in
 *   CAMIS_FORCE_HTTPS              default false: true redirects a plain http read and refuses a write
 */

return [
    // Sent on every answer of the api middleware group.
    'headers' => [
        'X-Content-Type-Options' => (string) env('CAMIS_X_CONTENT_TYPE_OPTIONS', 'nosniff'),
        'Referrer-Policy' => (string) env('CAMIS_REFERRER_POLICY', 'no-referrer'),
        'X-Frame-Options' => (string) env('CAMIS_X_FRAME_OPTIONS', 'DENY'),
        'Permissions-Policy' => (string) env('CAMIS_PERMISSIONS_POLICY', 'accelerometer=(), ambient-light-sensor=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()'),
    ],

    // A JSON answer loads nothing and is framed by nothing. An HTML page (the admin panel's, which
    // needs its own scripts and styles) never gets it.
    'json_content_security_policy' => (string) env('CAMIS_CONTENT_SECURITY_POLICY', "default-src 'none'; frame-ancestors 'none'"),

    // Off by default: a host still reached over plain http must not be pinned to https.
    'hsts' => [
        'max_age' => max(0, (int) env('CAMIS_HSTS_MAX_AGE', 0)),
        'include_subdomains' => (bool) env('CAMIS_HSTS_INCLUDE_SUBDOMAINS', false),
        'preload' => (bool) env('CAMIS_HSTS_PRELOAD', false),
    ],

    'force_https' => (bool) env('CAMIS_FORCE_HTTPS', false),
];
