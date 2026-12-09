<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Support\StrapiRateLimits;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The content API's throttle (CAMIS_REST_THROTTLE_PER_MINUTE, off by default): a turn of the
 * request's bucket in StrapiRateLimits::refuseContent, per client address, or per API token. It
 * runs on the content routes, the users routes, the role routes (reads and writes), the permissions
 * read, the plugin services and GraphQL, after StrapiApiToken has read the token and before the
 * session's credentials, so refused requests count too. A route with a credential throttle of its
 * own (a password change, an account's deletion) takes no turn here: it is counted per account
 * already.
 */
final class StrapiRestThrottle
{
    public function handle(Request $request, Closure $next): Response
    {
        if (! self::throttledOnItsOwn($request)) {
            StrapiRateLimits::refuseContent($request);
        }

        return $next($request);
    }

    private static function throttledOnItsOwn(Request $request): bool
    {
        foreach ($request->route()?->gatherMiddleware() ?? [] as $middleware) {
            if (is_string($middleware) && str_starts_with($middleware, StrapiThrottle::class.':')) {
                return true;
            }
        }

        return false;
    }
}
