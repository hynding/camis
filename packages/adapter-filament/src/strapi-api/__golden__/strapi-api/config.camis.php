<?php

// @camis:generated — do not edit.

declare(strict_types=1);

return [
    // Requests per minute allowed on each group of credential routes (sign-in, registration,
    // password recovery, ...), each group in a bucket of its own per client address, or per
    // account for a password change.
    'auth_throttle_per_minute' => max(1, (int) env('CAMIS_AUTH_THROTTLE_PER_MINUTE', 10)),

    // Sign-ins an hour to one name, from whatever address, and requests an hour that check one
    // account's password (a change of it, the account's deletion); 0, the default, counts none.
    'sign_in_per_account_per_hour' => max(0, (int) env('CAMIS_SIGN_IN_PER_ACCOUNT_PER_HOUR', 0)),
    'password_per_account_per_hour' => max(0, (int) env('CAMIS_PASSWORD_PER_ACCOUNT_PER_HOUR', 0)),

    // Cloudflare Turnstile's secret key: with it set, a sign-up must carry the token its widget gave
    // the visitor, in the header X-Captcha-Token (CamisCaptcha). Empty asks for none.
    'captcha' => [
        'turnstile_secret' => trim((string) env('TURNSTILE_SECRET_KEY', '')),
    ],

    // Strapi's api.rest config, as a new Strapi project ships it: the page size when a request
    // names none, the largest one allowed (0 = no cap), and whether lists count their total.
    'rest' => [
        'default_limit' => env('CAMIS_REST_DEFAULT_LIMIT', 25),
        'max_limit' => env('CAMIS_REST_MAX_LIMIT', 100),
        'with_count' => (bool) env('CAMIS_REST_WITH_COUNT', true),
        // Strapi 5 sends components only when populate names them; true keeps sending them
        // always, as camis did before, for clients written against that.
        'always_populate_components' => (bool) env('CAMIS_REST_ALWAYS_POPULATE_COMPONENTS', false),
        // Requests per minute each client address may make to the content API (StrapiRestThrottle);
        // 0, the default, counts none, as Strapi does.
        'throttle_per_minute' => max(0, (int) env('CAMIS_REST_THROTTLE_PER_MINUTE', 0)),
        // The same per API token, whose requests the address's bucket does not count; 0, the
        // default, leaves a token's requests uncounted.
        'token_throttle_per_minute' => max(0, (int) env('CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE', 0)),
    ],

    // Strapi's api.documents.strictRelations, on as a new Strapi project ships it: a write must
    // keep a required relation or file. false skips that check, as Strapi did before.
    'documents' => [
        'strict_relations' => (bool) env('CAMIS_STRICT_RELATIONS', true),
    ],
];
