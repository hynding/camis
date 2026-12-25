<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Carbon\CarbonImmutable;
use Illuminate\Database\Query\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Symfony\Component\HttpFoundation\Cookie;

/**
 * A session's refresh token is its id and a secret, of which only a hash is kept. Rotating it
 * opens a successor and moves the access tokens the session issued onto it, so ending a session
 * revokes them at once rather than at their expiry, as Strapi's stateless tokens would be.
 *
 * A token is issued only while the account's row still holds the credentials it was read with
 * (StrapiAccountCredentials), so no sign-in outlives a change of them that it raced.
 */
final class StrapiSessions
{
    private const TABLE = 'strapi_sessions';

    private const PREFIX = 'session:';

    /** The name of a legacy-mode token, which no session owns. */
    private const LEGACY = 'api';

    // Strapi's user-agent heuristics in its order: the more specific tokens first.
    private const BROWSERS = [
        '~\bEdg(?:e|A|iOS)?/~' => 'Edge',
        '~\b(?:OPR|Opera)/~' => 'Opera',
        '~\bSamsungBrowser/~' => 'Samsung Internet',
        '~\bVivaldi/~' => 'Vivaldi',
        '~\b(?:YaBrowser|Yowser)/~' => 'Yandex Browser',
        '~\bBrave/~' => 'Brave',
        '~\b(?:Firefox|FxiOS)/~' => 'Firefox',
        '~\b(?:Chrome|CriOS|Chromium)/~' => 'Chrome',
        '~\bSafari/~' => 'Safari',
    ];

    private const SYSTEMS = [
        '~\bWindows NT\b~' => 'Windows',
        '~\b(?:iPhone|iPad|iPod)\b~' => 'iOS',
        '~\bAndroid\b~' => 'Android',
        '~\b(?:Macintosh|Mac OS X)\b~' => 'macOS',
        '~\bCrOS\b~' => 'ChromeOS',
        '~\bLinux\b~' => 'Linux',
    ];

    public static function refreshMode(): bool
    {
        return config('camis.users_permissions.jwt_management') === 'refresh';
    }

    /** A login's answer: the refresh token goes in the body, or in a cookie when one is asked for. */
    public static function login(Request $request, User $user): JsonResponse
    {
        $wire = ['user' => StrapiUsers::wire($user)];
        if (! self::refreshMode()) {
            return response()->json(['jwt' => self::lasting($user)] + $wire);
        }
        $deviceId = $request->json('deviceId');
        $tokens = self::open($user, is_string($deviceId) && $deviceId !== '' ? $deviceId : null, self::metadata($request));

        return self::respond($request, $tokens, $wire);
    }

    /** A registration's: a session on a device of its own, its tokens in the body. */
    public static function registered(Request $request, User $user): array
    {
        $wire = ['user' => StrapiUsers::wire($user)];
        if (! self::refreshMode()) {
            return ['jwt' => self::lasting($user)] + $wire;
        }

        return self::body(self::open($user, (string) Str::uuid(), self::metadata($request))) + $wire;
    }

    /** After a password change or reset, which ended every session: one starts on a new device. */
    public static function reissue(User $user): array
    {
        $wire = ['user' => StrapiUsers::wire($user)];
        if (! self::refreshMode()) {
            return ['jwt' => self::lasting($user)] + $wire;
        }

        return self::body(self::open($user, (string) Str::uuid(), null)) + $wire;
    }

    /**
     * Ends every session of the account and revokes every token it has, of either mode. A change of
     * its password or address does so by itself; a hook calls this for any other reason to.
     */
    public static function end(User $user): void
    {
        CamisAccountRow::transaction(static function () use ($user): void {
            StrapiAccountCredentials::lock($user->getKey());
            DB::table(self::TABLE)->where('user_id', $user->getKey())->delete();
            Sanctum::$personalAccessTokenModel::query()
                ->where('tokenable_type', $user->getMorphClass())->where('tokenable_id', $user->getKey())->delete();
        });
    }

    /** The refresh token a request presents: its cookie first, then its body. */
    public static function presented(Request $request): ?string
    {
        $cookie = $request->cookie(self::cookieName());
        if (is_string($cookie) && $cookie !== '') {
            return $cookie;
        }
        $token = $request->json('refreshToken');

        return is_string($token) && $token !== '' ? $token : null;
    }

    /**
     * A browser attaches the refresh cookie to a request any site makes, and on /auth/refresh it
     * is the only credential. It is taken from a request whose Origin is this app's own or a CORS
     * origin allowed credentials, or, with no Origin, one carrying a header that a page of another
     * site cannot send without a preflight, which CORS refuses it with credentials.
     */
    public static function refuseForeignCookie(Request $request): void
    {
        $cookie = $request->cookie(self::cookieName());
        if (! is_string($cookie) || $cookie === '' || self::fromOwnPage($request)) {
            return;
        }

        throw new StrapiError(403, 'ForbiddenError', 'The refresh cookie is not accepted from this origin');
    }

    /**
     * The successor of a refresh token and an access token for it, or null when the token may no
     * longer be used. The old session stays behind as rotated, so the token cannot be used twice.
     *
     * @return array{jwt: string, refreshToken: string, expiresAt: string}|null
     */
    public static function rotate(string $token): ?array
    {
        $current = self::usable($token);
        $user = $current === null ? null : User::query()->find($current->user_id);
        if ($current === null || $user === null) {
            return null;
        }
        $sessionId = bin2hex(random_bytes(16));
        $secret = bin2hex(random_bytes(32));

        return CamisAccountRow::transaction(function () use ($current, $user, $sessionId, $secret): ?array {
            // The account's row first, as whatever ends its sessions takes it: the successor is
            // then either ended with them, or finds its parent gone.
            StrapiAccountCredentials::lock($current->user_id);
            $claimed = DB::table(self::TABLE)->where('session_id', $current->session_id)->where('status', 'active')
                ->update(['status' => 'rotated', 'child_id' => $sessionId]);
            if ($claimed !== 1) {
                return null;
            }
            self::insert($current->user_id, $sessionId, $secret, $current->device_id, $current->metadata, $current->absolute_expires_at);
            self::tokens([$current->session_id])->update(['name' => self::PREFIX.$sessionId]);

            return ['jwt' => self::accessToken($user, $sessionId), 'refreshToken' => $sessionId.'.'.$secret, 'expiresAt' => (string) $current->absolute_expires_at];
        });
    }

    /** The session a usable refresh token names. */
    public static function sessionOf(?string $token): ?string
    {
        return $token === null ? null : self::usable($token)?->session_id;
    }

    /** The session behind the request's access token. */
    public static function current(Request $request): ?string
    {
        $name = $request->user()?->currentAccessToken()?->name ?? null;

        return is_string($name) && str_starts_with($name, self::PREFIX) ? substr($name, strlen(self::PREFIX)) : null;
    }

    /** The account's sessions as Strapi lists them: the current one first, then the latest used. */
    public static function list(User $user, ?string $current): array
    {
        $sessions = DB::table(self::TABLE)->where('user_id', $user->getKey())->where('status', 'active')->orderBy('id')->get()
            ->map(fn (object $row): array => self::entry($row, $current))
            ->all();
        usort($sessions, fn (array $a, array $b): int => $a['current'] !== $b['current']
            ? ($a['current'] ? -1 : 1)
            : strcmp($b['lastActiveAt'], $a['lastActiveAt']));

        return $sessions;
    }

    public static function revoke(User $user, string $sessionId): bool
    {
        $session = DB::table(self::TABLE)->where('user_id', $user->getKey())->where('session_id', $sessionId);
        if (! $session->exists()) {
            return false;
        }
        self::close($session);

        return true;
    }

    /** Revokes the request's access token itself, for a token whose session is gone or never was. */
    public static function dropAccessToken(Request $request): void
    {
        $token = $request->user()?->currentAccessToken();
        if (is_a($token, Sanctum::$personalAccessTokenModel)) {
            $token->delete();
        }
    }

    /** Ends every session of $user, or every one on a device. */
    public static function invalidate(User $user, ?string $deviceId = null): void
    {
        self::close(DB::table(self::TABLE)->where('user_id', $user->getKey())
            ->when($deviceId !== null, fn (Builder $q) => $q->where('device_id', $deviceId)));
    }

    public static function cookieMode(Request $request): bool
    {
        return (bool) config('camis.users_permissions.sessions.http_only') || $request->header('x-strapi-refresh-cookie') === 'httpOnly';
    }

    /**
     * The refresh cookie, kept until its session's absolute expiry (refreshing cannot outlast it),
     * which the caller had when it issued the token; without one, for the browser session.
     */
    public static function cookie(string $refreshToken, ?string $expiresAt): Cookie
    {
        return self::make($refreshToken, $expiresAt === null ? 0 : CarbonImmutable::parse($expiresAt));
    }

    /** A browser replaces a cookie only with one that matches it, so it is cleared as it was set. */
    public static function forget(): Cookie
    {
        return self::make(null, 1);
    }

    /**
     * Whether a logout should clear the cookie that named $session (null: no usable session):
     * only when that session is gone, since another tab's newer sign-in may own the cookie.
     */
    public static function cookieEnded(?string $session): bool
    {
        return $session === null || ! DB::table(self::TABLE)->where('session_id', $session)->exists();
    }

    /** @param array{jwt: string, refreshToken: string, expiresAt?: string} $tokens */
    public static function respond(Request $request, array $tokens, array $body = []): JsonResponse
    {
        if (! self::cookieMode($request)) {
            return response()->json(self::body($tokens) + $body);
        }

        return response()->json(['jwt' => $tokens['jwt'], 'expiresIn' => self::lifespan('access_token_lifespan')] + $body)->withCookie(self::cookie($tokens['refreshToken'], $tokens['expiresAt'] ?? null));
    }

    /**
     * The tokens as a response body shows them, with the seconds the access token lasts, which
     * Strapi's answers do not say: without it a client learns its token expired only when refused.
     *
     * @param array{jwt: string, refreshToken: string, expiresAt?: string} $tokens
     * @return array{jwt: string, refreshToken: string, expiresIn: int}
     */
    private static function body(array $tokens): array
    {
        return ['jwt' => $tokens['jwt'], 'refreshToken' => $tokens['refreshToken'], 'expiresIn' => self::lifespan('access_token_lifespan')];
    }

    private static function make(?string $value, int|\DateTimeInterface $expires): Cookie
    {
        $options = (array) config('camis.users_permissions.sessions.cookie', []);

        return new Cookie(
            self::cookieName(),
            $value,
            $expires,
            self::cookiePath(),
            $options['domain'] ?? null,
            self::cookieSecure(),
            true,
            true,
            (string) ($options['same_site'] ?? 'strict'),
        );
    }

    /** Strapi's legacy token, good for jwt.expiresIn (30 days unless configured; 0: no expiry). */
    private static function lasting(User $user): string
    {
        $lifespan = (int) config('camis.users_permissions.jwt_lifespan', 2592000);

        return self::whileHeld($user, fn (): string => $user->createToken(self::LEGACY, ['*'], $lifespan > 0 ? now()->addSeconds($lifespan) : null)->plainTextToken);
    }

    /** What $issue issues, refused as a wrong password is once the account's credentials have changed. */
    private static function whileHeld(User $user, \Closure $issue): mixed
    {
        $issued = StrapiAccountCredentials::whileHeld($user, $issue);

        return $issued === false ? throw StrapiError::validation('Invalid identifier or password') : $issued;
    }

    /** @return array{jwt: string, refreshToken: string, expiresAt: string} */
    private static function open(User $user, ?string $deviceId, ?array $metadata): array
    {
        self::sweep();
        $sessionId = bin2hex(random_bytes(16));
        $secret = bin2hex(random_bytes(32));
        $absolute = self::stamp(CarbonImmutable::now()->addSeconds(self::lifespan('max_refresh_token_lifespan')));

        return self::whileHeld($user, function () use ($user, $deviceId, $metadata, $sessionId, $secret, $absolute): array {
            self::insert($user->getKey(), $sessionId, $secret, $deviceId, $metadata === null ? null : json_encode($metadata), $absolute);

            return ['jwt' => self::accessToken($user, $sessionId), 'refreshToken' => $sessionId.'.'.$secret, 'expiresAt' => $absolute];
        });
    }

    private static function insert(mixed $userId, string $sessionId, string $secret, ?string $deviceId, ?string $metadata, string $absolute): void
    {
        $now = CarbonImmutable::now();
        DB::table(self::TABLE)->insert([
            'session_id' => $sessionId,
            'user_id' => $userId,
            'device_id' => $deviceId,
            'status' => 'active',
            'child_id' => null,
            'metadata' => $metadata,
            'token_hash' => hash('sha256', $secret),
            'expires_at' => self::stamp($now->addSeconds(self::lifespan('idle_refresh_token_lifespan'))),
            'absolute_expires_at' => $absolute,
            'created_at' => self::stamp($now),
        ]);
    }

    private static function accessToken(User $user, string $sessionId): string
    {
        return $user->createToken(self::PREFIX.$sessionId, ['*'], now()->addSeconds(self::lifespan('access_token_lifespan')))->plainTextToken;
    }

    /** An active session inside its idle and absolute windows whose secret the token holds. */
    private static function usable(string $token): ?object
    {
        [$sessionId, $secret] = array_pad(explode('.', $token, 2), 2, '');
        $session = DB::table(self::TABLE)->where('session_id', $sessionId)->first();
        if ($session === null || $session->status !== 'active' || ! hash_equals($session->token_hash, hash('sha256', $secret))) {
            return null;
        }
        $now = CarbonImmutable::now();
        if (CarbonImmutable::parse($session->expires_at)->lte($now) || CarbonImmutable::parse($session->absolute_expires_at)->lte($now)) {
            return null;
        }

        return $session;
    }

    /** Ends sessions and the access tokens they issued. */
    private static function close(Builder $sessions): void
    {
        $ids = (clone $sessions)->pluck('session_id')->all();
        self::tokens($ids)->delete();
        $sessions->delete();
    }

    private static function tokens(array $sessionIds): \Illuminate\Database\Eloquent\Builder
    {
        return Sanctum::$personalAccessTokenModel::query()
            ->whereIn('name', array_map(fn (string $id): string => self::PREFIX.$id, $sessionIds));
    }

    /**
     * Without a scheduler to rely on, about one login in fifty clears the sessions and access
     * tokens that can no longer be used, as Strapi clears its sessions every fifty calls.
     */
    private static function sweep(): void
    {
        if (random_int(1, 50) !== 1) {
            return;
        }
        $now = self::stamp(CarbonImmutable::now());
        DB::table(self::TABLE)->where(fn (Builder $q) => $q->where('expires_at', '<', $now)->orWhere('absolute_expires_at', '<', $now))->delete();
        Sanctum::$personalAccessTokenModel::query()->where('name', 'like', self::PREFIX.'%')->where('expires_at', '<', now())->delete();
    }

    private static function entry(object $session, ?string $current): array
    {
        $metadata = is_string($session->metadata) ? (array) json_decode($session->metadata, true) : [];

        return array_filter([
            'id' => $session->session_id,
            'deviceId' => $session->device_id,
            'deviceName' => $metadata['deviceName'] ?? null,
            'current' => $current !== null && $session->session_id === $current,
            'loginAt' => $metadata['loginAt'] ?? null,
            'lastActiveAt' => CarbonImmutable::parse($session->created_at)->utc()->format('Y-m-d\TH:i:s.v\Z'),
        ], fn (mixed $value): bool => $value !== null);
    }

    private static function metadata(Request $request): array
    {
        $deviceName = self::deviceName($request->userAgent());
        $metadata = ['loginAt' => CarbonImmutable::now()->utc()->format('Y-m-d\TH:i:s.v\Z')];

        return $deviceName === null ? $metadata : $metadata + ['deviceName' => $deviceName];
    }

    /** "Chrome on macOS", or whichever half is known; the header is clamped before it is scanned. */
    private static function deviceName(?string $userAgent): ?string
    {
        if ($userAgent === null || $userAgent === '') {
            return null;
        }
        $agent = substr($userAgent, 0, 1024);
        $browser = self::first(self::BROWSERS, $agent);
        $os = self::first(self::SYSTEMS, $agent);

        return $browser !== null && $os !== null ? "{$browser} on {$os}" : ($browser ?? $os);
    }

    private static function first(array $patterns, string $agent): ?string
    {
        foreach ($patterns as $pattern => $name) {
            if (preg_match($pattern, $agent) === 1) {
                return $name;
            }
        }

        return null;
    }

    private static function fromOwnPage(Request $request): bool
    {
        $origin = $request->headers->get('Origin');
        if ($origin === null) {
            return $request->headers->has('X-Requested-With') || $request->headers->has('x-strapi-refresh-cookie');
        }

        return in_array($origin, [$request->getSchemeAndHttpHost(), self::originOf((string) config('app.url'))], true)
            || self::credentialedCorsOrigin($origin);
    }

    /** An origin config/cors.php lets read a response made with credentials, as HandleCors matches it. */
    private static function credentialedCorsOrigin(string $origin): bool
    {
        if (! (bool) config('cors.supports_credentials')) {
            return false;
        }
        foreach ((array) config('cors.allowed_origins', []) as $allowed) {
            if (is_string($allowed) && $allowed !== '*' && Str::is($allowed, $origin)) {
                return true;
            }
        }
        foreach ((array) config('cors.allowed_origins_patterns', []) as $pattern) {
            if (is_string($pattern) && preg_match($pattern, $origin) === 1) {
                return true;
            }
        }

        return false;
    }

    private static function originOf(string $url): ?string
    {
        $parts = parse_url($url);
        if (! is_array($parts) || ! isset($parts['scheme'], $parts['host'])) {
            return null;
        }

        return $parts['scheme'].'://'.$parts['host'].(isset($parts['port']) ? ':'.$parts['port'] : '');
    }

    private static function cookiePath(): string
    {
        $path = config('camis.users_permissions.sessions.cookie.path');

        return is_string($path) && $path !== '' ? $path : '/api/auth';
    }

    /** Plain HTTP only where it is asked for in local development, where http://localhost serves. */
    private static function cookieSecure(): bool
    {
        return (bool) config('camis.users_permissions.sessions.cookie.secure', true) || ! app()->environment('local');
    }

    private static function cookieName(): string
    {
        $name = config('camis.users_permissions.sessions.cookie.name');

        return is_string($name) && $name !== '' ? $name : 'strapi_up_refresh';
    }

    private static function lifespan(string $key): int
    {
        return (int) config("camis.users_permissions.sessions.{$key}");
    }

    private static function stamp(CarbonImmutable $moment): string
    {
        return $moment->format('Y-m-d H:i:s.v');
    }
}
