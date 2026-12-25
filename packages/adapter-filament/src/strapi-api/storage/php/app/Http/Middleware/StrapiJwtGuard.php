<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Models\User;
use App\Support\StrapiAccountStamps;
use Closure;
use DomainException;
use Firebase\JWT\ExpiredException;
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use Firebase\JWT\SignatureInvalidException;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;
use UnexpectedValueException;

/**
 * Authenticates a request with the JWT Strapi's users-permissions plugin issues: HS256 over
 * `{ id, iat, exp }`, with the account's stamp once it has one (StrapiAccountStamps), signed with the same JWT_SECRET the Strapi instance uses, so a token minted
 * by either app is accepted by both.
 *
 * Every failure — no header, a token that will not decode, an unknown user, a blocked one — raises
 * AuthenticationException, which StrapiErrors renders as the 401 `UnauthorizedError` envelope.
 * One exception for all of them is the point: the response never says which check failed, exactly
 * as Strapi's own does not.
 */
class StrapiJwtGuard
{
    public function handle(Request $request, Closure $next): Response
    {
        $user = $this->authenticate($request);

        $request->setUserResolver(fn () => $user);
        // Policies resolve the user through the auth guard rather than the request, so
        // $this->authorize() in a controller needs this second half.
        Auth::setUser($user);

        return $next($request);
    }

    private function authenticate(Request $request): User
    {
        $token = $request->bearerToken();
        $secret = (string) config('camis.jwt_secret');

        // Refuse an unconfigured secret rather than decode with it: an empty key would let every
        // signature verify against ''.
        if ($token === null || $token === '' || $secret === '') {
            throw new AuthenticationException();
        }

        try {
            $payload = JWT::decode($token, new Key($secret, 'HS256'));
        } catch (ExpiredException|SignatureInvalidException|UnexpectedValueException|DomainException) {
            // php-jwt reports an expired token, a bad signature, a malformed token and an
            // unexpected algorithm as subclasses of these two; none of that detail may escape.
            throw new AuthenticationException();
        }

        $id = is_object($payload) && isset($payload->id) ? $payload->id : null;
        $user = is_int($id) || (is_string($id) && ctype_digit($id)) ? User::find((int) $id) : null;

        if (! $user instanceof User || (bool) $user->blocked) {
            throw new AuthenticationException();
        }
        // Read after the user, so a change between the two refuses the token rather than taking it.
        if (($payload->stamp ?? null) !== StrapiAccountStamps::current((int) $user->id)) {
            throw new AuthenticationException();
        }

        return $user;
    }
}
