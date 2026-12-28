<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * The sign-up captcha: with TURNSTILE_SECRET_KEY set, a sign-up carries the token Cloudflare
 * Turnstile's widget gave the visitor, which only Cloudflare can tell is good. It comes in a header,
 * since a registration refuses a body key it does not know. Without a secret nothing is asked.
 *
 * What cannot be checked is refused as a bad token is: were it let through, whoever can keep the
 * app from reaching Cloudflare could sign up unasked. The log then says why, since only the
 * operator can put it right; it names neither the secret nor the token.
 */
final class CamisCaptcha
{
    private const HEADER = 'X-Captcha-Token';

    private const VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

    /** Turnstile's errors that are the visitor's to put right, by solving another captcha. */
    private const VISITORS = ['invalid-input-response', 'timeout-or-duplicate'];

    public static function check(Request $request): void
    {
        $secret = (string) config('camis.captcha.turnstile_secret', '');
        if ($secret === '') {
            return;
        }
        $token = trim((string) $request->headers->get(self::HEADER, ''));
        if ($token === '') {
            throw StrapiError::validation('Please complete the captcha.');
        }
        if (! self::accepts($secret, $token, $request->ip())) {
            throw StrapiError::validation('The captcha was not accepted. Please try again.');
        }
    }

    private static function accepts(string $secret, string $token, ?string $address): bool
    {
        try {
            $response = Http::asForm()->connectTimeout(5)->timeout(10)
                ->post(self::VERIFY, ['secret' => $secret, 'response' => $token, ...($address === null ? [] : ['remoteip' => $address])]);
            $answer = $response->json();
        } catch (\Throwable $error) {
            Log::error('The sign-up captcha could not be checked: '.$error->getMessage());

            return false;
        }
        $answer = is_array($answer) ? $answer : [];
        if (($answer['success'] ?? null) === true) {
            return true;
        }
        $codes = array_filter((array) ($answer['error-codes'] ?? []), 'is_string');
        if ($codes === [] || array_diff($codes, self::VISITORS) !== []) {
            Log::error('The sign-up captcha could not be checked: Turnstile answered '.($codes === [] ? "HTTP {$response->status()} and no verdict" : implode(', ', $codes)));
        }

        return false;
    }
}
