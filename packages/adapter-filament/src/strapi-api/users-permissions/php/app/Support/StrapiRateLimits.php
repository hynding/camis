<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Http\Exceptions\ThrottleRequestsException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;

/**
 * The credential throttle, one bucket per group of routes (sign-in, register, recovery,
 * password-reset, confirmation, provider, refresh, password-change, account-deletion) so a flood of
 * one never locks out another. A sign-in, recovery mail or confirmation mail counts per client
 * address and the name it gives, so a guesser at one name, or everyone behind one address, cannot
 * lock another account out; the address's turns across every name it tries meet a ceiling of their
 * own. A password change and an account's deletion count per account, so a stolen access token gets
 * no more guesses at the password from more addresses. Every other group counts per address, and
 * must: GraphQL's sign-in, registration and recovery take a caller's session as Strapi's do, and
 * each account whose token a caller sent would buy its address a fresh bucket.
 * A named group's turn is taken by its controller, with the very name it then looks the account
 * up by: nothing here reads a request's fields, so the turn and the lookup cannot disagree. The REST
 * routes and the GraphQL mutations take their turns here, so both count the same ones. Rates are
 * read per request, so a cached route file keeps no stale number. The content API's throttle
 * (refuseContent) has buckets of its own, apart from every credential group's. Every key names a
 * client address, a name or a mail address only by an HMAC of it under APP_KEY (keyed()).
 */
final class StrapiRateLimits
{
    /** Groups with a rate of their own; every other group uses the credential rate. */
    private const RATES = ['refresh' => 'camis.users_permissions.sessions.refresh_throttle_per_minute'];

    /** Groups counted per caller account, since each needs a session that names its caller. */
    private const PER_ACCOUNT = ['password-change', 'account-deletion'];

    /** Groups counted per address and the name they give, by refuseNamed alone. */
    private const NAMED = ['sign-in', 'recovery', 'confirmation'];

    private const ADDRESS_RATE = 'camis.users_permissions.auth_address_throttle_per_minute';

    /** Takes a turn of $group's bucket: null when allowed, else the seconds until the next one. */
    public static function attempt(Request $request, string $group): ?int
    {
        if (in_array($group, self::NAMED, true)) {
            throw new \LogicException("The {$group} throttle counts the name given, through refuseNamed()");
        }

        return self::take('camis-throttle|'.$group.'|'.self::caller($request, $group), self::rate($group));
    }

    /** Takes a turn of $group's bucket, refused with the wait once it is full. */
    public static function refuse(Request $request, string $group): void
    {
        $wait = self::attempt($request, $group);
        if ($wait !== null) {
            throw self::tooMany($group, $wait);
        }
    }

    /**
     * A named group's turn: $identifier is the name the account is about to be looked up by. One
     * bucket for the name, with the case, width and accents a database collation may ignore folded
     * out, and the address's ceiling across every name it tries. Nothing the lookup finds bears on
     * it: a bucket of the account's own would tell a caller which names are one account, or that
     * one exists. A name a collation matches that folding does not is bounded by the ceiling.
     */
    public static function refuseNamed(Request $request, string $group, string $identifier): void
    {
        $address = 'camis-throttle|'.$group.'|'.self::keyedAddress((string) $request->ip());
        $name = self::keyed(self::folded($identifier));
        $waits = [
            self::take($address.'|id:'.$name, self::rate($group)),
            self::take($address, max(self::rate($group), (int) config(self::ADDRESS_RATE, 50))),
        ];
        $wait = max(array_map(fn (?int $w): int => $w ?? 0, $waits));
        if ($wait > 0) {
            throw self::tooMany($group, $wait);
        }
    }

    /**
     * Whether a mail of $kind may go to $address now, taking its turn: each kind of account mail
     * goes to an address the caller names, so it is bounded per recipient, whoever asks. Its turn is
     * taken where the mail is sent, after the answer when accounts are hidden, so a mail skipped
     * changes neither the answer nor its time.
     */
    public static function mailable(string $kind, string $address): bool
    {
        $key = 'camis-mail|'.$kind.'|'.self::keyed(self::folded($address));

        return RateLimiter::hit($key, 3600) <= max(1, (int) config('camis.users_permissions.account_mail_per_hour', 3));
    }

    /**
     * The content API's turn (StrapiRestThrottle): per client address at
     * CAMIS_REST_THROTTLE_PER_MINUTE; a request an API token authenticated per token instead, at
     * CAMIS_REST_TOKEN_THROTTLE_PER_MINUTE, so a scheduled client writing many rows is not limited
     * as a browser is, nor does it use up the address's bucket. A rate of 0 counts nothing.
     */
    public static function refuseContent(Request $request): void
    {
        $token = class_exists(StrapiApiTokens::class) ? StrapiApiTokens::current() : null;
        [$caller, $rate] = $token === null
            ? [self::keyedAddress((string) $request->ip()), (int) config('camis.rest.throttle_per_minute', 0)]
            : ['token:'.$token->getKey(), (int) config('camis.rest.token_throttle_per_minute', 0)];
        if ($rate <= 0) {
            return;
        }
        $wait = self::take('camis-throttle|rest|'.$caller, $rate);
        if ($wait !== null) {
            throw self::limited($rate, $wait);
        }
    }

    public static function tooMany(string $group, int $wait): ThrottleRequestsException
    {
        return self::limited(self::rate($group), $wait);
    }

    private static function limited(int $rate, int $wait): ThrottleRequestsException
    {
        return new ThrottleRequestsException('Too Many Attempts.', null, ['Retry-After' => $wait, 'X-RateLimit-Limit' => $rate, 'X-RateLimit-Remaining' => 0]);
    }

    public static function rate(string $group): int
    {
        return max(1, (int) config(self::RATES[$group] ?? 'camis.auth_throttle_per_minute', 10));
    }

    /** The count hit() returns decides, so parallel requests cannot all pass one check. */
    private static function take(string $key, int $max): ?int
    {
        return RateLimiter::hit($key, 60) > $max ? max(1, RateLimiter::availableIn($key)) : null;
    }

    /** The name without the case, width and accents a database collation may ignore. */
    public static function folded(string $identifier): string
    {
        $decomposed = \Normalizer::normalize(trim($identifier), \Normalizer::FORM_KD);

        return mb_convert_case((string) preg_replace('/\p{Mn}+/u', '', is_string($decomposed) ? $decomposed : $identifier), MB_CASE_FOLD);
    }

    private static function caller(Request $request, string $group): string
    {
        $user = in_array($group, self::PER_ACCOUNT, true) ? $request->user() : null;

        return $user === null ? self::keyedAddress((string) $request->ip()) : 'user:'.$user->getAuthIdentifier();
    }

    /** How a client address is counted: never the address itself, an HMAC of it (keyed()). */
    public static function keyedAddress(string $address): string
    {
        return 'ip:'.self::keyed($address);
    }

    /**
     * The first 32 hex digits of an HMAC-SHA256 of $value under APP_KEY, as the endpoint guard keys
     * its counts: the cache holds no address or name a caller gave, and no list of them reverses it
     * without the key. With no APP_KEY there is nothing to key with, so this refuses (a 500) rather
     * than count in the clear. A new APP_KEY starts every count afresh.
     */
    private static function keyed(string $value): string
    {
        $secret = (string) config('app.key');
        if ($secret === '') {
            throw new \RuntimeException('APP_KEY is empty, and the throttle keys its counts with it; set it (php artisan key:generate).');
        }

        return substr(hash_hmac('sha256', $value, $secret), 0, 32);
    }
}
