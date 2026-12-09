<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\URL;
use Symfony\Component\HttpFoundation\Response;

/**
 * CAMIS_FORCE_HTTPS: with it, every URL the app makes is https, a plain http read is redirected to
 * the same URL over https (308, which keeps the method), and any other plain http request is
 * refused in Strapi's error body. A write is refused rather than redirected: its body and its
 * credentials have already crossed the network in the clear, and a client that silently follows the
 * redirect would never learn it. bootstrap/app.php appends it to the global middleware, after
 * Laravel's TrustProxies, so behind a proxy Laravel trusts (trustProxies) the request reads https
 * from X-Forwarded-Proto; behind one it does not trust, every request reads http.
 */
final class CamisForceHttps
{
    public function handle(Request $request, Closure $next): Response
    {
        if (! config('camis-http.force_https')) {
            return $next($request);
        }
        URL::forceScheme('https');
        if ($request->isSecure()) {
            return $next($request);
        }
        if ($request->isMethod('GET') || $request->isMethod('HEAD')) {
            return new RedirectResponse('https://'.$request->getHost().$request->getRequestUri(), 308);
        }

        return new JsonResponse(['data' => null, 'error' => ['status' => 403, 'name' => 'ForbiddenError', 'message' => 'HTTPS is required', 'details' => new \stdClass()]], 403);
    }
}
