<?php

declare(strict_types=1);

namespace App\GraphQL;

use App\Http\Middleware\StrapiEndpointGuard;
use App\Support\StrapiError;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Symfony\Component\HttpFoundation\Response;

/**
 * The change of an account's address over GraphQL: each mutation is its REST route's guards and
 * controller, run in process with the caller's session, so both check the same roles, take turns
 * of the same limits and answer alike.
 */
final class CamisEmailChangeMutations
{
    private const PATHS = [
        'request' => '/api/account/email-change',
        'resend' => '/api/account/email-change/resend',
        'confirm' => '/api/account/email-change/confirm',
    ];

    /**
     * @param array<string, mixed> $args
     * @return array<string, mixed>
     */
    public static function answer(string $verb, array $args, Request $request): array
    {
        $inner = Request::create(self::PATHS[$verb], 'POST', [], [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_ACCEPT' => 'application/json',
            'REMOTE_ADDR' => (string) $request->ip(),
        ], (string) json_encode((object) $args));
        $route = Route::getRoutes()->match($inner);
        $inner->setRouteResolver(fn () => $route);
        $inner->setUserResolver($request->getUserResolver());
        $controller = app((string) $route->getControllerClass());
        try {
            $response = (new StrapiEndpointGuard())->handle($inner, fn (Request $inner): Response => $controller($inner));
        } catch (HttpResponseException $refused) {
            $response = $refused->getResponse();
        }
        $body = $response instanceof JsonResponse ? $response->getData(true) : [];
        if (isset($body['error'])) {
            $error = $body['error'];

            throw new StrapiError($error['status'], $error['name'], $error['message'], $error['details']);
        }

        return $body['data'];
    }
}
