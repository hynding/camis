<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The response headers of every answer, as config/camis-http.php sets them. CamisBootstrap applies
 * them to every answer, from bootstrap/app.php, before any provider registers; bootstrap/app.php
 * also registers this middleware on the api group, so that an app whose bootstrap/app.php predates
 * CamisBootstrap keeps them on its API answers. A header the answer already has is the route's own
 * choice and is kept; an empty setting sends none.
 */
final class CamisSecurityHeaders
{
    public function handle(Request $request, Closure $next): Response
    {
        return self::apply($request, $next($request));
    }

    public static function apply(Request $request, Response $response): Response
    {
        $headers = (array) config('camis-http.headers', []);
        // A JSON answer loads nothing. An HTML page keeps its scripts and styles (the admin panel's
        // Filament and Livewire run inline ones) under a policy that only binds what it frames, is
        // framed by, posts to and embeds. Any other answer (a file, a download) is left to its type.
        $policy = match (true) {
            self::isJson($response) => config('camis-http.json_content_security_policy'),
            self::isPage($response) => config('camis-http.page_content_security_policy'),
            default => null,
        };
        if ($policy !== null) {
            $headers['Content-Security-Policy'] = $policy;
        }
        // Sent whatever scheme the app sees: a browser ignores it over plain http (RFC 6797 section
        // 8.1), and an app behind a proxy that ends TLS sees plain http.
        $headers['Strict-Transport-Security'] = self::strictTransportSecurity();
        foreach ($headers as $name => $value) {
            if (is_string($name) && self::sendable($value) && ! $response->headers->has($name)) {
                $response->headers->set($name, $value);
            }
        }
        // It names PHP's version.
        $response->headers->remove('X-Powered-By');

        return $response;
    }

    /**
     * A value holding a carriage return, a line feed or a NUL (one pasted into .env, say) is taken
     * as empty: PHP refuses to send a header with a line break inside it or a NUL anywhere, which
     * would turn every answer into a 500, and a trailing line break is dropped with the rest so
     * that every such value is treated alike.
     *
     * @phpstan-assert-if-true non-empty-string $value
     */
    private static function sendable(mixed $value): bool
    {
        return is_string($value) && $value !== '' && strpbrk($value, "\r\n\0") === false;
    }

    private static function isJson(Response $response): bool
    {
        return preg_match('#^application/([\w.+-]+\+)?json\s*(;|$)#i', (string) $response->headers->get('Content-Type')) === 1;
    }

    private static function isPage(Response $response): bool
    {
        return preg_match('#^(text/html|application/xhtml\+xml)\s*(;|$)#i', (string) $response->headers->get('Content-Type')) === 1;
    }

    private static function strictTransportSecurity(): ?string
    {
        $maxAge = (int) config('camis-http.hsts.max_age', 0);
        if ($maxAge <= 0) {
            return null;
        }

        return 'max-age='.$maxAge
            .(config('camis-http.hsts.include_subdomains') ? '; includeSubDomains' : '')
            .(config('camis-http.hsts.preload') ? '; preload' : '');
    }
}
