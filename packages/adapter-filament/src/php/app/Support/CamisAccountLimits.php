<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Illuminate\Http\Exceptions\ThrottleRequestsException;
use Illuminate\Support\Facades\RateLimiter;

/**
 * The limits per account (issue #159), whoever asks: a caller with many addresses gets a fresh
 * bucket of the throttle for each. They count over an hour, in the cache, and are off until their
 * variable is set, since whoever knows an account's name can use its turns up. A name no account
 * has is counted like any other, so a refusal tells nothing of it. Every key names what it counts
 * only by an HMAC under APP_KEY (keyed()).
 */
final class CamisAccountLimits
{
    /** Refuses a sign-in to $identifier, the name given, once its turns of the hour are taken. */
    public static function refuseSignIn(string $identifier): void
    {
        $rate = (int) config('camis.sign_in_per_account_per_hour', 0);
        $wait = self::take('sign-in', self::folded($identifier), $rate);
        if ($wait !== null) {
            throw new ThrottleRequestsException('Too Many Attempts.', null, ['Retry-After' => $wait, 'X-RateLimit-Limit' => $rate, 'X-RateLimit-Remaining' => 0]);
        }
    }

    /**
     * The account a sign-in to $identifier found, or null for one its name is counted apart from: a
     * collation may take for it a name that folds to another (MySQL ignores control characters and
     * zero-width ones), and each such name would be fresh turns at the account.
     */
    public static function reached(?User $user, string $identifier): ?User
    {
        if ($user === null || (int) config('camis.sign_in_per_account_per_hour', 0) <= 0) {
            return $user;
        }
        $names = array_map(fn (mixed $name): string => self::folded((string) $name), [$user->username, $user->email]);

        return in_array(self::folded($identifier), $names, true) ? $user : null;
    }

    /** Takes a turn of the requests that check $account's password: null when allowed, else the wait. */
    public static function password(string $account): ?int
    {
        return self::take('password', $account, (int) config('camis.password_per_account_per_hour', 0));
    }

    /** The name without the case, width and accents a database collation may ignore. */
    public static function folded(string $identifier): string
    {
        $decomposed = \Normalizer::normalize(trim($identifier), \Normalizer::FORM_KD);

        return mb_convert_case((string) preg_replace('/\p{Mn}+/u', '', is_string($decomposed) ? $decomposed : $identifier), MB_CASE_FOLD);
    }

    /**
     * The first 32 hex digits of an HMAC-SHA256 of $value under APP_KEY, as the endpoint guard keys
     * its counts: the cache holds no address or name a caller gave, and no list of them reverses it
     * without the key. With no APP_KEY there is nothing to key with, so this refuses (a 500) rather
     * than count in the clear. A new APP_KEY starts every count afresh.
     */
    public static function keyed(string $value): string
    {
        $secret = (string) config('app.key');
        if ($secret === '') {
            throw new \RuntimeException('APP_KEY is empty, and the throttle keys its counts with it; set it (php artisan key:generate).');
        }

        return substr(hash_hmac('sha256', $value, $secret), 0, 32);
    }

    /** The count hit() returns decides, so parallel requests cannot all pass one check. */
    private static function take(string $kind, string $name, int $rate): ?int
    {
        if ($rate <= 0) {
            return null;
        }
        $key = "camis-account|{$kind}|".self::keyed($name);

        return RateLimiter::hit($key, 3600) > $rate ? max(1, RateLimiter::availableIn($key)) : null;
    }
}
