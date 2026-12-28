<?php

declare(strict_types=1);

/*
 * Laravel's HandleCors set up as Strapi's strapi::cors, with one deliberate difference.
 *
 * Strapi allows credentials and echoes the request's origin even when its origin list is `*`, so
 * any site can make a request carrying the visitor's cookies (the users-permissions refresh
 * cookie among them) and read the answer. Here credentials are allowed only for origins listed
 * explicitly: with `*` anywhere in CAMIS_CORS_ORIGIN, any origin is answered with
 * `Access-Control-Allow-Origin: *` and no credentials, which is all a client sending its token in
 * the Authorization header needs. A browser client that keeps its refresh token in the httpOnly
 * cookie (`credentials: 'include'`) from another origin must have that origin listed.
 *
 * A listed origin is named only to a request from it, and every answer varies by Origin.
 *
 * The env contract (each list comma-separated; `camis import strapi` writes them from the Strapi
 * project's config/middlewares):
 *   CAMIS_CORS_ORIGIN       origins allowed; `*` (the default) is any origin, without credentials
 *   CAMIS_CORS_CREDENTIALS  allow credentials for the listed origins (default true; never for `*`)
 *   CAMIS_CORS_METHODS, CAMIS_CORS_HEADERS, CAMIS_CORS_EXPOSE, CAMIS_CORS_MAX_AGE
 * With TURNSTILE_SECRET_KEY set, a sign-up's X-Captcha-Token is allowed beside the headers listed.
 */

/** @return list<string> */
$list = static fn (string $name, string $default): array => array_values(array_filter(
    array_map('trim', explode(',', (string) env($name, $default))),
    static fn (string $item): bool => $item !== '',
));

$origins = $list('CAMIS_CORS_ORIGIN', '*');
$headers = $list('CAMIS_CORS_HEADERS', 'Content-Type,Authorization,Origin,Accept,X-Requested-With,x-strapi-refresh-cookie');
if (trim((string) env('TURNSTILE_SECRET_KEY', '')) !== '' && array_intersect(['*', 'x-captcha-token'], array_map('strtolower', $headers)) === []) {
    $headers[] = 'X-Captcha-Token';
}

return [
    // strapi::cors runs on every route, not only the API.
    'paths' => ['*'],

    'allowed_methods' => $list('CAMIS_CORS_METHODS', 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS'),

    'allowed_origins' => $origins,

    // HandleCors answers a lone listed origin to every request, whatever its Origin, with no
    // `Vary: Origin`, so a cache in front could hand one origin's answer to another. Matching each
    // listed origin by an exact pattern as well keeps HandleCors naming only the origin that asked,
    // and varying every answer by Origin. `*` and wildcard origins need no pattern of ours.
    'allowed_origins_patterns' => in_array('*', $origins, true) ? [] : array_values(array_map(
        static fn (string $origin): string => '#^'.preg_quote($origin, '#').'\z#u',
        array_filter($origins, static fn (string $origin): bool => ! str_contains($origin, '*')),
    )),

    // Strapi's headers, and those a client sends to show the refresh cookie comes from its own
    // page (StrapiSessions refuses the cookie cross-site without one). `*` allows whichever
    // headers a preflight asks for, as Strapi does for an empty list.
    'allowed_headers' => $headers,

    // A throttled answer's Retry-After says when to try again.
    'exposed_headers' => $list('CAMIS_CORS_EXPOSE', 'Retry-After'),

    'max_age' => (int) env('CAMIS_CORS_MAX_AGE', 31536000),

    'supports_credentials' => (bool) env('CAMIS_CORS_CREDENTIALS', true) && ! in_array('*', $origins, true),
];
