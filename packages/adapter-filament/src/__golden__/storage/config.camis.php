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

    // Shared with Strapi: the HS256 secret both apps sign and verify JWTs with.
    'jwt_secret' => (string) env('JWT_SECRET', ''),

    // Mirrors Strapi's own users-permissions "Enable email confirmation" advanced setting.
    'email_confirmation' => (bool) env('CAMIS_EMAIL_CONFIRMATION', false),
];
