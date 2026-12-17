<?php

declare(strict_types=1);

namespace App\Hooks;

use App\Hooks\Contracts\MemoAuditMiddleware;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

// Ring 2 middleware — hand-written. camis seeds this once and never overwrites it.
final class MemoAudit implements MemoAuditMiddleware
{
    public function handle(Request $request, Closure $next): Response
    {
        // TODO: wrap the request (MemoPin).
        return $next($request);
    }
}
