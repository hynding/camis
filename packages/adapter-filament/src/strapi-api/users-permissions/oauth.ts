import { PHP_MARKER } from "../../hooks/names";
import { phpSingleQuoted } from "../../php-literal";
import { runtimePhp } from "../../runtime-php";

/**
 * Strapi users-permissions' sign-in providers: the settings it keeps per provider ("grant"), the
 * OAuth 1 and 2 round trips its connect middleware runs (oauth-connect, which replaced the
 * `grant` package), and each provider's profile check. Ported from strapi-php, which ports
 * upstream file for file; oauth-vectors.json is what it answers.
 */

export const PASSWORDLESS_MIGRATION_PATH =
  "database/migrations/0001_01_02_000004_allow_users_without_password.php";

export const emitPasswordlessMigration = (): string =>
  runtimePhp(
    new URL(
      "./php/database/migrations/0001_01_02_000004_allow_users_without_password.php",
      import.meta.url,
    ),
  );

export const emitStrapiProviders = (defaultRole: string | undefined): string => String.raw`<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\Support;

use App\Models\User;${defaultRole !== undefined ? "\nuse Spatie\\Permission\\Models\\Role;" : ""}

/**
 * users-permissions' providers: Strapi's defaults for each (its providers-registry), the settings
 * an administrator gives them over those defaults, and the profile each one vouches for.
 */
final class StrapiProviders
{
    private const MAX_USERNAME_ATTEMPTS = 10;

    /** The built-in providers' OAuth endpoints (grant's oauth.json, which Strapi inlines). */
    public const ENDPOINTS = [
        'discord' => ['oauth' => 2, 'authorize_url' => 'https://discord.com/api/oauth2/authorize', 'access_url' => 'https://discord.com/api/oauth2/token', 'scope_delimiter' => ' '],
        'facebook' => ['oauth' => 2, 'authorize_url' => 'https://www.facebook.com/dialog/oauth', 'access_url' => 'https://graph.facebook.com/oauth/access_token'],
        'google' => ['oauth' => 2, 'authorize_url' => 'https://accounts.google.com/o/oauth2/v2/auth', 'access_url' => 'https://oauth2.googleapis.com/token', 'scope_delimiter' => ' '],
        'github' => ['oauth' => 2, 'authorize_url' => 'https://github.com/login/oauth/authorize', 'access_url' => 'https://github.com/login/oauth/access_token'],
        'microsoft' => ['oauth' => 2, 'authorize_url' => 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'access_url' => 'https://login.microsoftonline.com/common/oauth2/v2.0/token', 'scope_delimiter' => ' '],
        'twitter' => ['oauth' => 1, 'request_url' => 'https://api.twitter.com/oauth/request_token', 'authorize_url' => 'https://api.twitter.com/oauth/authenticate', 'access_url' => 'https://api.twitter.com/oauth/access_token'],
        'instagram' => ['oauth' => 2, 'authorize_url' => 'https://api.instagram.com/oauth/authorize', 'access_url' => 'https://api.instagram.com/oauth/access_token', 'scope_delimiter' => ' '],
        'vk' => ['oauth' => 2, 'authorize_url' => 'https://oauth.vk.com/authorize', 'access_url' => 'https://oauth.vk.com/access_token'],
        'twitch' => ['oauth' => 2, 'authorize_url' => 'https://id.twitch.tv/oauth2/authorize', 'access_url' => 'https://id.twitch.tv/oauth2/token', 'scope_delimiter' => ' '],
        'linkedin' => ['oauth' => 2, 'authorize_url' => 'https://www.linkedin.com/oauth/v2/authorization', 'access_url' => 'https://www.linkedin.com/oauth/v2/accessToken', 'scope_delimiter' => ' '],
        'cognito' => ['oauth' => 2, 'authorize_url' => 'https://[subdomain]/oauth2/authorize', 'access_url' => 'https://[subdomain]/oauth2/token', 'scope_delimiter' => ' '],
        'reddit' => ['oauth' => 2, 'authorize_url' => 'https://ssl.reddit.com/api/v1/authorize', 'access_url' => 'https://ssl.reddit.com/api/v1/access_token', 'token_endpoint_auth_method' => 'client_secret_basic'],
        'auth0' => ['oauth' => 2, 'authorize_url' => 'https://[subdomain].auth0.com/authorize', 'access_url' => 'https://[subdomain].auth0.com/oauth/token', 'scope_delimiter' => ' '],
        'cas' => ['oauth' => 2, 'authorize_url' => 'https://[subdomain]/oidc/authorize', 'access_url' => 'https://[subdomain]/oidc/token'],
        'patreon' => ['oauth' => 2, 'authorize_url' => 'https://www.patreon.com/oauth2/authorize', 'access_url' => 'https://www.patreon.com/api/oauth2/token', 'scope_delimiter' => ' '],
        'keycloak' => ['oauth' => 2, 'authorize_url' => 'https://[subdomain]/protocol/openid-connect/auth', 'access_url' => 'https://[subdomain]/protocol/openid-connect/token', 'scope_delimiter' => ' '],
    ];

    /**
     * Strapi's settings for a new project, keys and spellings included: some providers name the
     * front-end page they return to "callbackUrl", which the connect flow does not read.
     *
     * @return array<string, array<string, mixed>>
     */
    public static function defaults(): array
    {
        $auth = rtrim((string) config('app.url'), '/').'/api/auth';
        $provider = fn (string $icon, array $settings): array => ['icon' => $icon, 'enabled' => false, 'key' => '', 'secret' => ''] + $settings;

        return [
            'email' => ['icon' => 'envelope', 'enabled' => true],
            'discord' => $provider('discord', ['callbackUrl' => "{$auth}/discord/callback", 'scope' => ['identify', 'email']]),
            'facebook' => $provider('facebook-square', ['callbackUrl' => "{$auth}/facebook/callback", 'scope' => ['email']]),
            'google' => $provider('google', ['callbackUrl' => "{$auth}/google/callback", 'scope' => ['email']]),
            'github' => $provider('github', ['callbackUrl' => "{$auth}/github/callback", 'scope' => ['user', 'user:email']]),
            'microsoft' => $provider('windows', ['callbackUrl' => "{$auth}/microsoft/callback", 'scope' => ['user.read']]),
            'twitter' => $provider('twitter', ['callbackUrl' => "{$auth}/twitter/callback"]),
            'instagram' => $provider('instagram', ['callbackUrl' => "{$auth}/instagram/callback", 'scope' => ['user_profile']]),
            'vk' => $provider('vk', ['callbackUrl' => "{$auth}/vk/callback", 'scope' => ['email']]),
            'twitch' => $provider('twitch', ['callbackUrl' => "{$auth}/twitch/callback", 'scope' => ['user:read:email']]),
            'linkedin' => $provider('linkedin', ['callbackUrl' => "{$auth}/linkedin/callback", 'scope' => ['r_liteprofile', 'r_emailaddress']]),
            'cognito' => $provider('aws', ['subdomain' => 'my.subdomain.com', 'callback' => "{$auth}/cognito/callback", 'scope' => ['email', 'openid', 'profile']]),
            'reddit' => $provider('reddit', ['callback' => "{$auth}/reddit/callback", 'scope' => ['identity']]),
            'auth0' => $provider('', ['subdomain' => 'my-tenant.eu', 'callback' => "{$auth}/auth0/callback", 'scope' => ['openid', 'email', 'profile']]),
            'cas' => $provider('book', ['callback' => "{$auth}/cas/callback", 'scope' => ['openid email'], 'subdomain' => 'my.subdomain.com/cas']),
            'patreon' => $provider('', ['callback' => "{$auth}/patreon/callback", 'scope' => ['identity', 'identity[email]']]),
            'keycloak' => $provider('', ['subdomain' => 'myKeycloakProvider.com/realms/myrealm', 'callback' => "{$auth}/keycloak/callback", 'scope' => ['openid', 'email', 'profile']]),
        ];
    }

    /**
     * Each provider's settings: what the admin saved over Strapi's defaults, key by key, so a
     * saved list replaces the default list rather than merging into it.
     *
     * @return array<string, array<string, mixed>>
     */
    public static function settings(): array
    {
        $stored = StrapiSettings::get('users-permissions.grant');
        $settings = [];
        foreach (self::defaults() as $name => $defaults) {
            $saved = is_array($stored[$name] ?? null) ? $stored[$name] : [];
            $settings[$name] = array_replace($defaults, array_filter($saved, fn (mixed $value): bool => $value !== null));
        }

        return $settings;
    }

    /** @param array<string, mixed> $values */
    public static function configure(string $name, array $values): void
    {
        $stored = StrapiSettings::get('users-permissions.grant');
        $current = is_array($stored[$name] ?? null) ? $stored[$name] : [];
        StrapiSettings::merge('users-permissions.grant', [$name => array_replace($current, $values)]);
    }

    public static function enabled(string $name): bool
    {
        return (bool) (self::settings()[$name]['enabled'] ?? false);
    }

    /**
     * The account a provider's answer signs in: the one made through it for that email, else a
     * new confirmed one (Strapi's providers service). With a sign-up screen a new account waits for
     * the screen's fields: null until the visitor has sent them.
     *
     * @param array<string, mixed> $grant
     * @param array<string, mixed>|null $fields
     */
    public static function connect(string $provider, array $grant, ?array $fields = null): User
    {
        $accessToken = self::firstFilled($grant['access_token'] ?? null, $grant['code'] ?? null, $grant['oauth_token'] ?? null);
        if (! self::filled($accessToken) && ! self::filled($grant['id_token'] ?? null)) {
            throw new \RuntimeException('No access_token.');
        }
        $profile = self::profile($provider, $grant, $accessToken);
        $email = mb_strtolower(is_scalar($profile['email'] ?? null) ? (string) $profile['email'] : '');
        if ($email === '') {
            throw new \RuntimeException('Email was not available.');
        }
        $users = User::query()->where('email', $email)->get();
        $advanced = StrapiUsers::advanced();
        // Compared here as well: a collation, or lowercasing, may read another's address in it.
        $user = $users->first(fn (User $found): bool => $found->provider === $provider && CamisAccountAddresses::same((string) $profile['email'], $found->email));
        if ($user === null && in_array($provider, StrapiUsers::linkByEmail(), true)) {
            // Not Strapi's rule: a provider this app trusts with addresses signs in the password
            // account of its address, which the answer has just proven is the visitor's.
            $user = $users->first(fn (User $found): bool => $found->provider === 'local' && CamisAccountAddresses::same((string) $profile['email'], $found->email));
            if ($user !== null && ! (bool) $user->confirmed) {
                $user->forceFill(['confirmed' => true])->save();
            }
        }
        if ($user === null && CamisAccountAddresses::stored($profile['email']) === null) {
            throw new \RuntimeException(CamisAccountAddresses::MESSAGE);
        }
        if ($user === null && ! (bool) ($advanced['allow_register'] ?? false)) {
            throw new \RuntimeException('Register action is actually not available.');
        }
        if ($user !== null) {
            return $user;
        }
        if ($users->isNotEmpty() && (bool) ($advanced['unique_email'] ?? false)) {
            throw new \RuntimeException('Email is already taken.');
        }
${
  defaultRole !== undefined
    ? `        $role = Role::query()->where('name', ${phpSingleQuoted(defaultRole)})->first()
            ?? throw new \\RuntimeException('Impossible to find the default role');
`
    : ""
}        $named = is_string($profile['username'] ?? null) ? trim($profile['username']) : '';
        $username = self::validUsername($named !== '' ? $named : explode('@', $email)[0]);
        if (CamisSignUp::screens() && $fields === null) {
            throw CamisSignUp::required($provider);
        }
        $given = CamisSignUp::screen($provider, $email, $username, $fields ?? []);
        $user = StrapiUsers::add([
            'username' => $username,
            'email' => $email,
            'password' => null,
            'provider' => $provider,
            'confirmed' => true,
        ]);${defaultRole !== undefined ? "\n        $user->assignRole($given ?? $role);" : ""}
        event(new \Illuminate\Auth\Events\Registered($user));

        return $user;
    }

    /**
     * What the provider says of the signed-in account (Strapi's authCallback for it).
     *
     * @param array<string, mixed> $grant
     * @return array{username: mixed, email: mixed}
     */
    public static function profile(string $provider, array $grant, mixed $accessToken): array
    {
        $settings = self::settings();
        $setting = fn (string $key): string => StrapiOAuth::stringify($settings[$provider][$key] ?? 'undefined');

        return match ($provider) {
            'discord' => self::discord(self::body(StrapiOAuth::bearerGet('https://discord.com/api/users/@me', $accessToken))),
            'facebook' => self::requireEmail(self::body(StrapiOAuth::bearerGet('https://graph.facebook.com/me', $accessToken, ['fields' => 'name,email'])), 'name', 'Facebook'),
            'google' => self::google(self::body(StrapiOAuth::fetchJson('https://oauth2.googleapis.com/tokeninfo?access_token='.rawurlencode(StrapiOAuth::stringify($accessToken))))),
            'github' => self::github($accessToken),
            'microsoft' => self::microsoft(self::body(StrapiOAuth::bearerGet('https://graph.microsoft.com/v1.0/me', $accessToken))),
            'twitter' => self::twitter($grant, $accessToken, $settings['twitter'] ?? []),
            'instagram' => self::instagram(self::body(StrapiOAuth::bearerGet('https://graph.instagram.com/me', $accessToken, ['fields' => 'id,username']))),
            'vk' => self::vk($grant, $accessToken),
            'twitch' => self::twitch(self::body(StrapiOAuth::bearerGet('https://api.twitch.tv/helix/users', $accessToken, [], ['Client-Id' => $setting('key')]))),
            'linkedin' => self::linkedin($accessToken),
            'cognito' => self::cognito($grant, $settings['cognito'] ?? []),
            'reddit' => self::reddit(self::body(StrapiOAuth::bearerGet('https://oauth.reddit.com/api/v1/me', $accessToken, [], ['user-agent' => 'strapi']))),
            'auth0' => self::auth0(self::body(StrapiOAuth::bearerGet('https://'.$setting('subdomain').'.auth0.com/userinfo', $accessToken))),
            'cas' => self::cas(self::body(StrapiOAuth::bearerGet('https://'.$setting('subdomain').'/oidc/profile', $accessToken))),
            'patreon' => self::patreon(self::body(StrapiOAuth::bearerGet('https://www.patreon.com/api/oauth2/v2/identity?fields[user]=full_name,email,is_email_verified', $accessToken))),
            'keycloak' => self::keycloak(self::body(StrapiOAuth::bearerGet('https://'.$setting('subdomain').'/protocol/openid-connect/userinfo', $accessToken))),
            default => throw new \RuntimeException('Unknown auth provider'),
        };
    }

    private static function discord(array $body): array
    {
        if (($body['verified'] ?? null) !== true) {
            throw new \RuntimeException('Email not verified by Discord');
        }
        $discriminator = $body['discriminator'] ?? null;
        $username = self::filled($discriminator) && $discriminator !== '0'
            ? StrapiOAuth::stringify($body['username'] ?? null).'#'.StrapiOAuth::stringify($discriminator)
            : ($body['username'] ?? null);

        return ['username' => $username, 'email' => $body['email'] ?? null];
    }

    private static function requireEmail(array $body, string $usernameKey, string $label): array
    {
        if (! self::filled($body['email'] ?? null)) {
            throw new \RuntimeException("Email not verified by {$label}");
        }

        return ['username' => $body[$usernameKey] ?? null, 'email' => $body['email']];
    }

    private static function google(array $body): array
    {
        $verified = $body['verified_email'] ?? $body['email_verified'] ?? null;
        if ($verified !== true && $verified !== 'true') {
            throw new \RuntimeException('Email not verified by Google');
        }

        return ['username' => explode('@', StrapiOAuth::stringify($body['email'] ?? null))[0], 'email' => $body['email'] ?? null];
    }

    /** A public email must be one GitHub verified; without one, the primary must be verified. */
    private static function github(mixed $accessToken): array
    {
        $headers = ['user-agent' => 'strapi'];
        $user = self::body(StrapiOAuth::bearerGet('https://api.github.com/user', $accessToken, [], $headers));
        $listed = StrapiOAuth::bearerGet('https://api.github.com/user/emails', $accessToken, [], $headers);
        $emails = is_array($listed) && array_is_list($listed) ? array_filter($listed, 'is_array') : [];
        if (self::filled($user['email'] ?? null)) {
            foreach ($emails as $entry) {
                if (($entry['email'] ?? null) === $user['email'] && ($entry['verified'] ?? null) === true) {
                    return ['username' => $user['login'] ?? null, 'email' => $user['email']];
                }
            }

            throw new \RuntimeException('Email not verified by GitHub');
        }
        foreach ($emails as $entry) {
            if (($entry['primary'] ?? null) === true) {
                if (($entry['verified'] ?? null) !== true) {
                    break;
                }

                return ['username' => $user['login'] ?? null, 'email' => $entry['email'] ?? null];
            }
        }

        throw new \RuntimeException('Email not verified by GitHub');
    }

    private static function microsoft(array $body): array
    {
        return ['username' => $body['userPrincipalName'] ?? null, 'email' => $body['userPrincipalName'] ?? null];
    }

    private static function twitter(array $grant, mixed $accessToken, array $settings): array
    {
        $secret = $grant['access_secret'] ?? null;
        if (! self::filled($secret)) {
            throw new \RuntimeException('Twitter authentication requires a completed OAuth session');
        }
        $raw = is_array($grant['raw'] ?? null) ? $grant['raw'] : [];
        $body = self::body(StrapiOAuth::twitterGet(
            'https://api.twitter.com/1.1/account/verify_credentials.json',
            ['include_email' => 'true', 'screen_name' => $raw['screen_name'] ?? null],
            $settings['key'] ?? null,
            $settings['secret'] ?? null,
            $accessToken,
            $secret,
        ));

        return self::requireEmail($body, 'screen_name', 'Twitter');
    }

    private static function instagram(array $body): array
    {
        return ['username' => $body['username'] ?? null, 'email' => StrapiOAuth::stringify($body['username'] ?? 'undefined').'@strapi.io'];
    }

    private static function vk(array $grant, mixed $accessToken): array
    {
        $raw = is_array($grant['raw'] ?? null) ? $grant['raw'] : [];
        if (! self::filled($raw['email'] ?? null) || ! self::filled($raw['user_id'] ?? null)) {
            throw new \RuntimeException('VK authentication requires a completed OAuth session');
        }
        $body = self::body(StrapiOAuth::bearerGet('https://api.vk.com/method/users.get', $accessToken, ['user_ids' => $raw['user_id'], 'v' => '5.122']));
        $first = is_array($body['response'] ?? null) ? ($body['response'][0] ?? null) : null;
        if (! is_array($first) || $first === []) {
            throw new \RuntimeException('Invalid VK access token');
        }

        return [
            'username' => StrapiOAuth::stringify($first['last_name'] ?? 'undefined').' '.StrapiOAuth::stringify($first['first_name'] ?? 'undefined'),
            'email' => $raw['email'],
        ];
    }

    private static function twitch(array $body): array
    {
        $first = is_array($body['data'][0] ?? null) ? $body['data'][0] : [];
        if (! self::filled($first['email'] ?? null)) {
            throw new \RuntimeException('Email not verified by Twitch');
        }

        return ['username' => $first['login'] ?? null, 'email' => $first['email']];
    }

    private static function linkedin(mixed $accessToken): array
    {
        $profile = self::body(StrapiOAuth::bearerGet('https://api.linkedin.com/v2/me', $accessToken));
        $emails = self::body(StrapiOAuth::bearerGet('https://api.linkedin.com/v2/emailAddress?q=members&projection=(elements*(handle~))', $accessToken));
        if (! is_array($emails['elements'] ?? null)) {
            throw new \RuntimeException("Cannot read properties of undefined (reading '0')");
        }
        $email = is_array($emails['elements'][0]['handle~'] ?? null) ? $emails['elements'][0]['handle~'] : [];
        if (! self::filled($email['emailAddress'] ?? null)) {
            throw new \RuntimeException('Email not verified by LinkedIn');
        }

        return ['username' => $profile['localizedFirstName'] ?? null, 'email' => $email['emailAddress']];
    }

    private static function cognito(array $grant, array $settings): array
    {
        $jwks = $settings['jwksurl'] ?? null;
        if (! is_string($jwks) || parse_url($jwks, PHP_URL_SCHEME) === null) {
            throw new \RuntimeException('Invalid URL');
        }
        if (! self::filled($grant['id_token'] ?? null)) {
            throw new \RuntimeException('Cognito authentication requires a completed OAuth session');
        }
        $claims = StrapiOAuth::verifyIdToken(StrapiOAuth::stringify($grant['id_token']), $jwks);
        if (($claims['email_verified'] ?? null) !== true) {
            throw new \RuntimeException('Email not verified by Cognito');
        }

        return ['username' => $claims['cognito:username'] ?? null, 'email' => $claims['email'] ?? null];
    }

    private static function reddit(array $body): array
    {
        return ['username' => $body['name'] ?? null, 'email' => StrapiOAuth::stringify($body['name'] ?? 'undefined').'@strapi.io'];
    }

    private static function auth0(array $body): array
    {
        if (self::filled($body['email'] ?? null) && ($body['email_verified'] ?? null) !== true) {
            throw new \RuntimeException('Email not verified by Auth0');
        }
        $username = self::firstFilled($body['username'] ?? null, $body['nickname'] ?? null, $body['name'] ?? null);
        $username = self::filled($username) ? $username : explode('@', StrapiOAuth::stringify($body['email'] ?? null))[0];
        $email = self::filled($body['email'] ?? null)
            ? $body['email']
            : preg_replace('/\s+/', '.', StrapiOAuth::stringify($username)).'@strapi.io';

        return ['username' => $username, 'email' => $email];
    }

    private static function cas(array $body): array
    {
        $attributes = is_array($body['attributes'] ?? null) ? $body['attributes'] : [];
        if (self::filled($body['attributes'] ?? null)) {
            $username = self::filled($attributes['strapiusername'] ?? null) ? $attributes['strapiusername'] : self::firstFilled($body['id'] ?? null, $body['sub'] ?? null);
            $email = self::firstFilled($attributes['strapiemail'] ?? null, $attributes['email'] ?? null);
        } else {
            $username = self::firstFilled($body['strapiusername'] ?? null, $body['id'] ?? null, $body['sub'] ?? null);
            $email = self::firstFilled($body['strapiemail'] ?? null, $body['email'] ?? null);
        }
        if (! self::filled($username) || ! self::filled($email)) {
            logger()->warning('CAS Response Body did not contain required attributes: '.json_encode($body, JSON_UNESCAPED_SLASHES));
        }
        $verified = $body['email_verified'] ?? ($attributes['email_verified'] ?? null);
        if (self::filled($email) && $verified !== true) {
            throw new \RuntimeException('Email not verified by CAS');
        }

        return ['username' => $username, 'email' => $email];
    }

    private static function patreon(array $body): array
    {
        $patron = is_array($body['data']['attributes'] ?? null) ? $body['data']['attributes'] : [];
        if (($patron['is_email_verified'] ?? null) !== true) {
            throw new \RuntimeException('Email not verified by Patreon');
        }

        return ['username' => $patron['full_name'] ?? null, 'email' => $patron['email'] ?? null];
    }

    private static function keycloak(array $body): array
    {
        if (($body['email_verified'] ?? null) !== true) {
            throw new \RuntimeException('Email not verified by Keycloak');
        }

        return ['username' => $body['preferred_username'] ?? null, 'email' => $body['email'] ?? null];
    }

    /** The name the provider gave, unless it is short or taken; then with four digits, then a UUID. */
    private static function validUsername(string $base): string
    {
        $attempt = 0;
        do {
            $candidate = $attempt === 0 && mb_strlen($base) >= 3 ? $base : $base.random_int(1000, 9998);
            $taken = User::query()->where('username', $candidate)->exists();
            $attempt++;
        } while ($taken && $attempt <= self::MAX_USERNAME_ATTEMPTS);

        return $taken ? (string) \Illuminate\Support\Str::uuid() : $candidate;
    }

    private static function body(mixed $body): array
    {
        return is_array($body) ? $body : [];
    }

    private static function filled(mixed $value): bool
    {
        return $value !== null && $value !== false && $value !== '' && $value !== 0 && $value !== 0.0 && $value !== [];
    }

    /** JavaScript's a || b || c: the first filled value, else the last. */
    private static function firstFilled(mixed ...$values): mixed
    {
        foreach ($values as $value) {
            if (self::filled($value)) {
                return $value;
            }
        }

        return $values === [] ? null : $values[array_key_last($values)];
    }
}
`;

export const emitStrapiOAuth = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiOAuth.php", import.meta.url));

export const emitConnectController = (): string =>
  runtimePhp(new URL("./php/app/Http/Controllers/Api/ConnectController.php", import.meta.url));
