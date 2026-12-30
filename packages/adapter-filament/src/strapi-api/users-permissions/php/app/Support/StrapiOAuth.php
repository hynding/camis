<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;

/**
 * The OAuth round trip of Strapi's connect middleware: /connect/:provider sends the browser to
 * the provider with a state kept in the session, and its callback trades the code for tokens,
 * keeps them in the session and sends the browser to the front end, which then signs in with
 * /auth/:provider/callback. Requests to providers go through Laravel's HTTP client.
 */
final class StrapiOAuth
{
    private const SESSION_KEY = 'strapi_grant';

    /** @return array<string, mixed>|null */
    public static function grant(Request $request): ?array
    {
        $grant = $request->session()->get(self::SESSION_KEY);

        return is_array($grant) ? $grant : null;
    }

    /** @param array<string, mixed> $grant */
    public static function setGrant(Request $request, array $grant): void
    {
        $request->session()->put(self::SESSION_KEY, $grant);
    }

    /** Drops what a provider's round trip left in the session. */
    public static function forget(Request $request): void
    {
        $request->session()->forget(self::SESSION_KEY);
    }

    public static function redirectUri(string $provider): string
    {
        return rtrim((string) config('app.url'), '/').'/api/connect/'.$provider.'/callback';
    }

    /**
     * A provider's endpoints with its settings, or null when it has none to run with.
     *
     * @param array<string, mixed> $settings
     * @return array<string, mixed>|null
     */
    public static function provider(string $name, array $settings): ?array
    {
        $endpoints = StrapiProviders::ENDPOINTS[$name] ?? array_intersect_key($settings, array_flip(['oauth', 'authorize_url', 'access_url', 'request_url', 'scope_delimiter', 'token_endpoint_auth_method']));
        $filled = fn (string $key): bool => ! in_array($endpoints[$key] ?? null, [null, '', false], true);
        if (! $filled('authorize_url') || ! $filled('access_url') || (($endpoints['oauth'] ?? null) === 1 && ! $filled('request_url'))) {
            return null;
        }

        return array_filter(['name' => $name] + $endpoints + [
            'key' => $settings['key'] ?? null,
            'secret' => $settings['secret'] ?? null,
            'scope' => $settings['scope'] ?? null,
            'subdomain' => $settings['subdomain'] ?? null,
            'callback' => $settings['callback'] ?? null,
            'redirect_uri' => self::redirectUri($name),
        ], fn (mixed $value): bool => $value !== null);
    }

    /** @param array<string, mixed> $provider */
    public static function start(Request $request, array $provider): RedirectResponse
    {
        $dynamic = self::grant($request)['dynamic'] ?? null;
        $kept = is_array($dynamic) && $dynamic !== [] ? ['dynamic' => $dynamic] : [];
        if (($provider['oauth'] ?? null) === 1) {
            $token = self::oauth1Request('POST', (string) $provider['request_url'], $provider['key'] ?? null, $provider['secret'] ?? null, null, null, ['oauth_callback' => $provider['redirect_uri']]);
            self::setGrant($request, $kept + ['provider' => $provider['name'], 'request' => $token]);

            return redirect()->away($provider['authorize_url'].'?oauth_token='.rawurlencode(self::stringify($token['oauth_token'] ?? 'undefined')));
        }
        $state = bin2hex(random_bytes(20));
        self::setGrant($request, $kept + ['provider' => $provider['name'], 'state' => $state]);

        return redirect()->away(self::authorizeUrl($provider).'&state='.rawurlencode($state));
    }

    /**
     * Back from the provider: any failure goes to the front end as error and error_description,
     * and leaves no tokens in the session.
     *
     * @param array<string, mixed> $provider
     */
    public static function finish(Request $request, array $provider, string $callbackUrl): RedirectResponse
    {
        try {
            if (($provider['oauth'] ?? null) === 1) {
                $session = self::grant($request) ?? [];
                $requested = is_array($session['request'] ?? null) ? $session['request'] : [];
                $oauthToken = $request->query('oauth_token');
                if (in_array($requested['oauth_token'] ?? null, [null, ''], true) || $oauthToken !== $requested['oauth_token']) {
                    throw new \RuntimeException('OAuth1 token mismatch');
                }
                $tokens = self::oauth1Request('POST', (string) $provider['access_url'], $provider['key'] ?? null, $provider['secret'] ?? null, $oauthToken, $requested['oauth_token_secret'] ?? null, ['oauth_verifier' => $request->query('oauth_verifier')]);
            } else {
                $error = $request->query('error');
                if ($error !== null && $error !== '') {
                    self::setGrant($request, []);

                    return self::redirectWithPayload($callbackUrl, ['error' => $error, 'error_description' => $request->query('error_description')]);
                }
                $code = $request->query('code');
                if ($code === null || $code === '') {
                    throw new \RuntimeException('OAuth2 missing code parameter');
                }
                // A session without a state is refused too, which closes login CSRF.
                $state = self::grant($request)['state'] ?? null;
                if (in_array($state, [null, ''], true) || $request->query('state') !== $state) {
                    throw new \RuntimeException('OAuth2 state mismatch');
                }
                $tokens = self::exchange($provider, (string) $code);
            }
            self::setGrant($request, ['response' => self::trim(self::tokensToPayload($provider, $tokens), (string) $provider['name'])]);

            return self::redirectWithPayload($callbackUrl, []);
        } catch (\Throwable $error) {
            self::setGrant($request, []);

            return self::redirectWithPayload($callbackUrl, ['error' => 'oauth_error', 'error_description' => $error->getMessage()]);
        }
    }

    /**
     * A front-end page asked for in the connect request must be the configured one, on its origin
     * and path; its query may differ (Strapi's default callback validator).
     */
    public static function validCallback(mixed $callback, mixed $configured): bool
    {
        $page = is_string($callback) ? parse_url($callback) : false;
        $known = is_string($configured) ? parse_url($configured) : false;
        $absolute = fn (mixed $u): bool => is_array($u) && isset($u['scheme']) && (isset($u['host']) || ! in_array(strtolower($u['scheme']), ['http', 'https'], true));
        if (! $absolute($page) || ! $absolute($known)) {
            return false;
        }
        $origin = function (array $u): string {
            $scheme = strtolower((string) $u['scheme']);
            $port = isset($u['port']) && ! (($scheme === 'http' && (int) $u['port'] === 80) || ($scheme === 'https' && (int) $u['port'] === 443)) ? ':'.$u['port'] : '';

            return $scheme.'://'.strtolower((string) ($u['host'] ?? '')).$port;
        };
        $path = fn (array $u): string => isset($u['path']) && $u['path'] !== '' ? (string) $u['path'] : '/';

        return $origin($page) === $origin($known) && $path($page) === $path($known);
    }

    /** @param array<string, mixed> $payload */
    public static function redirectWithPayload(string $callbackUrl, array $payload): RedirectResponse
    {
        $params = [];
        foreach ($payload as $key => $value) {
            if ($key === 'raw') {
                foreach (is_array($value) ? $value : [] as $rawKey => $rawValue) {
                    $params["raw[{$rawKey}]"] = self::stringify($rawValue);
                }
            } elseif ($value !== null) {
                $params[(string) $key] = self::stringify($value);
            }
        }
        $hash = strpos($callbackUrl, '#');
        $fragment = $hash === false ? '' : substr($callbackUrl, $hash);
        $base = $hash === false ? $callbackUrl : substr($callbackUrl, 0, $hash);
        $base = explode('?', $base, 2)[0];
        $search = self::serialize(array_map(null, array_keys($params), array_values($params)));

        return redirect()->away($base.($search !== '' ? '?'.$search : '').$fragment);
    }

    /** @param array<string, mixed> $provider */
    private static function authorizeUrl(array $provider): string
    {
        $key = self::stringify($provider['key'] ?? null);
        $params = [['client_id', $key], ['response_type', 'code'], ['redirect_uri', self::stringify($provider['redirect_uri'])]];
        $scope = self::scope($provider['scope'] ?? null, is_string($provider['scope_delimiter'] ?? null) ? $provider['scope_delimiter'] : ',');
        if ($scope !== null) {
            $params[] = ['scope', $scope];
        }
        // An Instagram app with a numeric id signs in through Facebook's app_id.
        if ($provider['name'] === 'instagram' && preg_match('/^\d+$/', $key) === 1) {
            $params = array_values(array_filter($params, fn (array $p): bool => $p[0] !== 'client_id'));
            $params[] = ['app_id', $key];
            $params = array_map(fn (array $p): array => $p[0] === 'scope' ? ['scope', str_replace(' ', ',', $p[1])] : $p, $params);
        }

        return self::subdomain((string) $provider['authorize_url'], $provider['subdomain'] ?? null).'?'.self::serialize($params);
    }

    /**
     * @param array<string, mixed> $provider
     * @return array<string, mixed>
     */
    private static function exchange(array $provider, string $code): array
    {
        $key = self::stringify($provider['key'] ?? null);
        $secret = self::stringify($provider['secret'] ?? null);
        $body = ['grant_type' => 'authorization_code', 'code' => $code, 'redirect_uri' => self::stringify($provider['redirect_uri']), 'client_id' => $key, 'client_secret' => $secret];
        $headers = ['Content-Type' => 'application/x-www-form-urlencoded'];
        if (($provider['token_endpoint_auth_method'] ?? null) === 'client_secret_basic') {
            $headers['Authorization'] = 'Basic '.base64_encode("{$key}:{$secret}");
            unset($body['client_id'], $body['client_secret']);
        }
        if ($provider['name'] === 'instagram' && preg_match('/^\d+$/', $key) === 1) {
            unset($body['client_id'], $body['client_secret']);
            $body += ['app_id' => $key, 'app_secret' => $secret];
        }
        $response = self::fetch(self::subdomain((string) $provider['access_url'], $provider['subdomain'] ?? null), 'POST', $headers, self::serialize(array_map(null, array_keys($body), array_values($body))));
        $output = str_contains($response['headers']['content-type'] ?? '', 'application/json')
            ? (is_array($json = self::json($response)) ? $json : [])
            : array_column(self::parse($response['body']), 1, 0);
        if (! $response['ok']) {
            $message = $output['error_description'] ?? $output['error'] ?? null;

            throw new \RuntimeException(is_scalar($message) && (string) $message !== '' ? (string) $message : "Token exchange failed ({$response['status']})");
        }

        return $output;
    }

    /**
     * @param array<string, mixed> $provider
     * @param array<string, mixed> $tokens
     * @return array<string, mixed>
     */
    private static function tokensToPayload(array $provider, array $tokens): array
    {
        $filled = fn (string $key): bool => ! in_array($tokens[$key] ?? null, [null, '', false, 0], true);
        $data = ['raw' => $tokens];
        $keys = ($provider['oauth'] ?? null) === 1
            ? ['access_token' => 'oauth_token', 'access_secret' => 'oauth_token_secret']
            : ['id_token' => 'id_token', 'access_token' => 'access_token', 'refresh_token' => 'refresh_token'];
        foreach ($keys as $to => $from) {
            if ($filled($from)) {
                $data[$to] = $tokens[$from];
            }
        }

        return $data;
    }

    /**
     * What the session keeps of a provider's answer: only what signing in reads.
     *
     * @param array<string, mixed> $grant
     * @return array<string, mixed>
     */
    private static function trim(array $grant, string $provider): array
    {
        $raw = is_array($grant['raw'] ?? null) ? $grant['raw'] : [];
        $kept = match ($provider) {
            'cognito' => ['id_token' => $grant['id_token'] ?? null],
            'twitter' => [
                'access_token' => $grant['access_token'] ?? null,
                'access_secret' => $grant['access_secret'] ?? null,
                'raw' => in_array($raw['screen_name'] ?? null, [null, '', false, 0], true) ? null : ['screen_name' => $raw['screen_name']],
            ],
            'vk' => [
                'access_token' => $grant['access_token'] ?? null,
                'raw' => ($raw['email'] ?? null) !== null && ($raw['user_id'] ?? null) !== null ? ['email' => $raw['email'], 'user_id' => $raw['user_id']] : null,
            ],
            default => ['access_token' => $grant['access_token'] ?? null, 'oauth_token' => $grant['oauth_token'] ?? null, 'id_token' => $grant['id_token'] ?? null],
        };

        return array_filter($kept, fn (mixed $value): bool => $value !== null);
    }

    private static function scope(mixed $scope, string $delimiter): ?string
    {
        if (is_array($scope)) {
            $joined = implode($delimiter, array_map(self::stringify(...), array_filter($scope, fn (mixed $s): bool => ! in_array($s, [null, '', false, 0], true))));

            return $joined !== '' ? $joined : null;
        }

        return in_array($scope, [null, '', false, 0], true) ? null : self::stringify($scope);
    }

    private static function subdomain(string $url, mixed $subdomain): string
    {
        $at = strpos($url, '[subdomain]');

        return in_array($subdomain, [null, '', false], true) || $at === false ? $url : substr_replace($url, self::stringify($subdomain), $at, strlen('[subdomain]'));
    }

    /**
     * An OAuth 1 request signed with HMAC-SHA1 (RFC 5849), its form-encoded answer decoded.
     *
     * @param array<string, mixed> $params
     * @return array<string, string>
     */
    private static function oauth1Request(string $method, string $url, mixed $consumerKey, mixed $consumerSecret, mixed $token, mixed $tokenSecret, array $params): array
    {
        $response = self::fetch($url, $method, ['Authorization' => self::oauth1Header($method, $url, $params, $consumerKey, $consumerSecret, $token, $tokenSecret)]);
        if (! $response['ok']) {
            throw new \RuntimeException($response['body'] !== '' ? $response['body'] : "OAuth1 request failed ({$response['status']})");
        }

        return array_column(self::parse($response['body']), 1, 0);
    }

    /** @param array<string, mixed> $params */
    private static function oauth1Header(string $method, string $url, array $params, mixed $consumerKey, mixed $consumerSecret, mixed $token, mixed $tokenSecret): string
    {
        $parameters = [
            'oauth_consumer_key' => self::stringify($consumerKey),
            'oauth_nonce' => bin2hex(random_bytes(16)),
            'oauth_signature_method' => 'HMAC-SHA1',
            'oauth_timestamp' => (string) time(),
            'oauth_version' => '1.0',
        ] + (in_array($token, [null, ''], true) ? [] : ['oauth_token' => self::stringify($token)]);
        foreach ($params as $key => $value) {
            $parameters[(string) $key] = self::stringify($value);
        }
        ksort($parameters, SORT_STRING);
        $pairs = implode('&', array_map(fn (string $key, string $value): string => rawurlencode($key).'='.rawurlencode($value), array_keys($parameters), $parameters));
        $base = implode('&', [strtoupper($method), rawurlencode($url), rawurlencode($pairs)]);
        $signingKey = rawurlencode(self::stringify($consumerSecret)).'&'.rawurlencode($tokenSecret === null ? '' : self::stringify($tokenSecret));
        $parameters['oauth_signature'] = base64_encode(hash_hmac('sha1', $base, $signingKey, true));
        ksort($parameters, SORT_STRING);

        return 'OAuth '.implode(', ', array_map(fn (string $key, string $value): string => rawurlencode($key).'="'.rawurlencode($value).'"', array_keys($parameters), $parameters));
    }

    /**
     * A Twitter API read signed for the user: the query is signed as parameters, not in the URL.
     *
     * @param array<string, mixed> $query
     */
    public static function twitterGet(string $url, array $query, mixed $consumerKey, mixed $consumerSecret, mixed $token, mixed $tokenSecret): mixed
    {
        $signed = array_map(self::stringify(...), array_filter($query, fn (mixed $value): bool => $value !== null));
        $response = self::fetch(self::withQuery($url, $signed), 'GET', ['Authorization' => self::oauth1Header('GET', $url, $signed, $consumerKey, $consumerSecret, $token, $tokenSecret)]);
        $body = self::json($response);
        if (! $response['ok']) {
            $message = is_array($body) ? ($body['errors'][0]['message'] ?? null) : null;

            throw new \RuntimeException(is_string($message) && $message !== '' ? $message : "Twitter API error ({$response['status']})");
        }

        return $body;
    }

    /**
     * The claims of an RS256 id token signed by one of the provider's published keys.
     *
     * @return array<string, mixed>
     */
    public static function verifyIdToken(string $idToken, string $jwksUrl): array
    {
        $parts = explode('.', $idToken);
        $header = count($parts) === 3 ? json_decode(self::base64UrlDecode($parts[0]), true) : null;
        $claims = count($parts) === 3 ? json_decode(self::base64UrlDecode($parts[1]), true) : null;
        if (! is_array($header) || in_array($header['kid'] ?? null, [null, ''], true) || ! is_array($claims)) {
            throw new \RuntimeException('The provided token is not valid');
        }
        $response = self::fetch($jwksUrl);
        $keys = $response['ok'] && is_array($jwks = self::json($response)) && is_array($jwks['keys'] ?? null) ? $jwks['keys'] : [];
        $jwk = null;
        foreach ($keys as $candidate) {
            if (is_array($candidate) && ($candidate['kid'] ?? null) === $header['kid']) {
                $jwk = $candidate;
                break;
            }
        }
        $key = $jwk === null ? false : self::publicKey($jwk);
        $now = time();
        if ($key === false
            || ($header['alg'] ?? null) !== 'RS256'
            || openssl_verify("{$parts[0]}.{$parts[1]}", self::base64UrlDecode($parts[2]), $key, OPENSSL_ALGO_SHA256) !== 1
            || (isset($claims['nbf']) && is_numeric($claims['nbf']) && (int) $claims['nbf'] > $now)
            || (isset($claims['exp']) && is_numeric($claims['exp']) && $now >= (int) $claims['exp'])) {
            throw new \RuntimeException('There was an error verifying the token');
        }

        return $claims;
    }

    /** An RSA JWK as a key OpenSSL reads: its modulus and exponent in a DER SubjectPublicKeyInfo. */
    private static function publicKey(array $jwk): \OpenSSLAsymmetricKey|false
    {
        if (($jwk['kty'] ?? null) !== 'RSA' || ! is_string($jwk['n'] ?? null) || ! is_string($jwk['e'] ?? null)) {
            return false;
        }
        $length = function (int $length): string {
            if ($length < 0x80) {
                return chr($length);
            }
            $bytes = ltrim(pack('N', $length), "\x00");

            return chr(0x80 | strlen($bytes)).$bytes;
        };
        $integer = function (string $bytes) use ($length): string {
            $bytes = ltrim($bytes, "\x00");
            if ($bytes === '' || (ord($bytes[0]) & 0x80) !== 0) {
                $bytes = "\x00".$bytes;
            }

            return "\x02".$length(strlen($bytes)).$bytes;
        };
        $sequence = fn (string $content): string => "\x30".$length(strlen($content)).$content;
        $rsa = $sequence($integer(self::base64UrlDecode($jwk['n'])).$integer(self::base64UrlDecode($jwk['e'])));
        // rsaEncryption (1.2.840.113549.1.1.1) with NULL parameters
        $spki = $sequence($sequence("\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x01\x01\x05\x00")."\x03".$length(strlen($rsa) + 1)."\x00".$rsa);

        return openssl_pkey_get_public("-----BEGIN PUBLIC KEY-----\n".chunk_split(base64_encode($spki), 64, "\n")."-----END PUBLIC KEY-----\n");
    }

    /**
     * A provider read with the access token, its JSON answer decoded; an error status throws the
     * provider's message.
     *
     * @param array<string, mixed> $query
     * @param array<string, string> $headers
     */
    public static function bearerGet(string $url, mixed $accessToken, array $query = [], array $headers = []): mixed
    {
        return self::fetchJson($query === [] ? $url : self::withQuery($url, $query), ['Authorization' => 'Bearer '.self::stringify($accessToken)] + $headers);
    }

    /** @param array<string, string> $headers */
    public static function fetchJson(string $url, array $headers = []): mixed
    {
        $response = self::fetch($url, 'GET', $headers);
        $body = json_decode($response['body'], true);
        if (! str_contains($response['headers']['content-type'] ?? '', 'application/json') && json_last_error() !== JSON_ERROR_NONE) {
            $body = $response['body'];
        }
        if (! $response['ok']) {
            $message = is_array($body) ? ($body['error_description'] ?? $body['error'] ?? $body['message'] ?? null) : $body;

            throw new \RuntimeException(is_scalar($message) && (string) $message !== '' ? (string) $message : "HTTP {$response['status']}");
        }

        return $body;
    }

    /**
     * @param array<string, string> $headers
     * @return array{ok: bool, status: int, headers: array<string, string>, body: string}
     */
    private static function fetch(string $url, string $method = 'GET', array $headers = [], ?string $body = null): array
    {
        $request = Http::withHeaders($headers)->timeout(10);
        $response = $body === null
            ? $request->send($method, $url)
            : $request->withBody($body, $headers['Content-Type'] ?? 'application/x-www-form-urlencoded')->send($method, $url);
        $lowered = [];
        foreach ($response->headers() as $name => $values) {
            $lowered[strtolower((string) $name)] = implode(', ', (array) $values);
        }

        return ['ok' => $response->successful(), 'status' => $response->status(), 'headers' => $lowered, 'body' => $response->body()];
    }

    /** @param array{body: string} $response */
    private static function json(array $response): mixed
    {
        return json_decode($response['body'], true, 512, JSON_THROW_ON_ERROR);
    }

    /** @param array<string, mixed> $params */
    private static function withQuery(string $url, array $params): string
    {
        $hash = strpos($url, '#');
        $fragment = $hash === false ? '' : substr($url, $hash);
        [$base, $query] = array_pad(explode('?', $hash === false ? $url : substr($url, 0, $hash), 2), 2, '');
        $pairs = self::parse($query);
        foreach ($params as $key => $value) {
            if ($value === null) {
                continue;
            }
            $key = (string) $key;
            $found = false;
            $next = [];
            foreach ($pairs as [$k, $v]) {
                if ($k !== $key) {
                    $next[] = [$k, $v];
                } elseif (! $found) {
                    $next[] = [$k, self::stringify($value)];
                    $found = true;
                }
            }
            $pairs = $found ? $next : [...$next, [$key, self::stringify($value)]];
        }
        $search = self::serialize($pairs);

        return $base.($search !== '' ? '?'.$search : '').$fragment;
    }

    /** @return list<array{0: string, 1: string}> */
    private static function parse(string $query): array
    {
        $pairs = [];
        foreach (explode('&', ltrim($query, '?')) as $part) {
            if ($part !== '') {
                [$name, $value] = array_pad(explode('=', $part, 2), 2, '');
                $pairs[] = [urldecode($name), urldecode($value)];
            }
        }

        return $pairs;
    }

    /** URLSearchParams' serialization: form encoding, with * left as it is. */
    private static function serialize(array $pairs): string
    {
        $encode = fn (string $s): string => str_replace('%2A', '*', urlencode($s));

        return implode('&', array_map(fn (array $p): string => $encode((string) $p[0]).'='.$encode((string) $p[1]), $pairs));
    }

    /** JavaScript's String(value), which strapi-php's provider code relies on. */
    public static function stringify(mixed $value): string
    {
        return match (true) {
            $value === true => 'true',
            $value === false => 'false',
            $value === null => 'null',
            is_array($value) => implode(',', array_map(self::stringify(...), $value)),
            is_scalar($value) => (string) $value,
            default => '',
        };
    }

    private static function base64UrlDecode(string $value): string
    {
        return (string) base64_decode(strtr($value, '-_', '+/').str_repeat('=', (4 - strlen($value) % 4) % 4));
    }
}
