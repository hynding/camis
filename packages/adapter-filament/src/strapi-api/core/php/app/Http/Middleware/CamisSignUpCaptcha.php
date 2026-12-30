<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Support\CamisCaptcha;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The captcha of the registration route (CamisCaptcha), listed last: a request the route's throttle,
 * body type or session refuses costs no call to Cloudflare.
 */
final class CamisSignUpCaptcha
{
    public function handle(Request $request, Closure $next): Response
    {
        CamisCaptcha::check($request);

        return $next($request);
    }
}
