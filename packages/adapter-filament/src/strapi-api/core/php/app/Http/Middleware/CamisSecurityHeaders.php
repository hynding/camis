<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The response headers of every answer in the api middleware group (the content API, Strapi's
 * admin API, GraphQL, the transfer routes and hand-written routes), as config/camis-http.php sets
 * them. bootstrap/app.php registers it on the group, where route:cache cannot lose it, after
 * StrapiErrors, so the error envelope's answers get them too. A header the answer already has is
 * the route's own choice and is kept; an empty setting sends none.
 */
final class CamisSecurityHeaders
{
    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);
        $headers = (array) config('camis-http.headers', []);
        // The policy forbids everything a page would load, so it goes on JSON alone: a route of the
        // group may answer HTML or a file, and the admin panel's pages are not in the group.
        if (self::isJson($response)) {
            $headers['Content-Security-Policy'] = config('camis-http.json_content_security_policy');
        }
        // Over plain http a browser ignores it, and a host still reached that way must not be pinned.
        if ($request->isSecure()) {
            $headers['Strict-Transport-Security'] = self::strictTransportSecurity();
        }
        foreach ($headers as $name => $value) {
            if (is_string($name) && self::sendable($value) && ! $response->headers->has($name)) {
                $response->headers->set($name, $value);
            }
        }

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
