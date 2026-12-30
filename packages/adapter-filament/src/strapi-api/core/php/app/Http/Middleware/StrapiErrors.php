<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Support\StrapiError;
use Closure;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Contracts\Debug\ExceptionHandler;
use Illuminate\Database\QueryException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use PDOException;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

class StrapiErrors
{
    /** Strapi's admin API routes (routes/admin.php), among Filament's own /admin pages. */
    private const ADMIN_API = ['admin/init', 'admin/login', 'admin/register-admin', 'admin/users/me', 'admin/api-tokens', 'admin/api-tokens/*', 'admin/admin-tokens', 'admin/admin-tokens/*'];

    public function __construct(private readonly ExceptionHandler $handler)
    {
    }

    public function handle(Request $request, Closure $next): Response
    {
        $this->registerRenderer();

        // The MCP endpoint reads the client's Accept: it must name event streams.
        if (! $request->is('mcp')) {
            $request->headers->set('Accept', 'application/json');
        }

        return $next($request);
    }

    private function registerRenderer(): void
    {
        if (! method_exists($this->handler, 'renderable')) {
            return;
        }

        // A StrapiError is the client's mistake (a bad query or relation reference): answering it
        // is enough, and logging each one would fill a shared host's disk quota.
        if (method_exists($this->handler, 'dontReport')) {
            $this->handler->dontReport(StrapiError::class);
        }

        $this->handler->renderable(function (Throwable $e, Request $request): ?JsonResponse {
            if (! $request->is('api/*', 'graphql', 'admin/transfer/*', ...self::ADMIN_API)) {
                return null;
            }

            return match (true) {
                $e instanceof StrapiError => $this->error($e->status, $e->name, $e->getMessage(), $e->details),
                // A hand-written endpoint's own validation names each field, as Strapi's validator
                // does in details.errors; elsewhere the first message alone, as before.
                $e instanceof ValidationException && $request->route('camis.endpoint') !== null => $this->error(400, 'ValidationError', collect($e->errors())->flatten()->first() ?? 'Validation failed', ['errors' => self::fieldErrors($e)]),
                $e instanceof ValidationException => $this->error(400, 'ValidationError', collect($e->errors())->flatten()->first() ?? 'Validation failed'),
                // The database cannot be reached or the deployment is unfinished: the client may try
                // again, and is told nothing more. No input can cause one of these.
                $e instanceof PDOException && self::databaseIsUnavailable($e) => $this->error(503, 'ServiceUnavailableError', 'Service Unavailable'),
                $e instanceof QueryException => $this->error(400, 'ValidationError', 'Validation failed'),
                // Without credentials Strapi answers with the public role's verdict, and the public
                // role is granted nothing here; a token that does not verify is a 401.
                $e instanceof AuthenticationException && $request->bearerToken() === null => $this->error(403, 'ForbiddenError', 'Forbidden'),
                $e instanceof AuthenticationException => $this->error(401, 'UnauthorizedError', 'Missing or invalid credentials'),
                $e instanceof HttpResponseException => null,
                $e instanceof HttpExceptionInterface => $this->errorForStatus($e->getStatusCode(), $e->getMessage(), $e->getHeaders()),
                default => $this->error(500, 'InternalServerError', 'Internal Server Error'),
            };
        });
    }

    /**
     * Each failed rule as Strapi's validator lists it: the field's path, split at its dots, and
     * the message.
     *
     * @return list<array{path: list<string>, message: string, name: string}>
     */
    private static function fieldErrors(ValidationException $e): array
    {
        $errors = [];
        foreach ($e->errors() as $field => $messages) {
            foreach ((array) $messages as $message) {
                $errors[] = ['path' => explode('.', (string) $field), 'message' => (string) $message, 'name' => 'ValidationError'];
            }
        }

        return $errors;
    }

    private const SQLSTATE_CLASSES_OF_AN_UNREACHABLE_DATABASE = [
        'CONNECTION_EXCEPTION' => '08',
        'INVALID_AUTHORIZATION' => '28',
        'INSUFFICIENT_RESOURCES' => '53',
    ];

    private const SQLSTATES_OF_A_DATABASE_SHUTTING_DOWN = [
        'POSTGRESQL_ADMIN_SHUTDOWN' => '57P01',
        'POSTGRESQL_CRASH_SHUTDOWN' => '57P02',
        'POSTGRESQL_CANNOT_CONNECT_NOW' => '57P03',
        'POSTGRESQL_DATABASE_DROPPED' => '57P04',
    ];

    private const SQLSTATES_OF_A_SCHEMA_NOT_MIGRATED = [
        'MYSQL_TABLE_NOT_FOUND' => '42S02',
        'MYSQL_COLUMN_NOT_FOUND' => '42S22',
        'POSTGRESQL_UNDEFINED_TABLE' => '42P01',
        'POSTGRESQL_UNDEFINED_COLUMN' => '42703',
    ];

    private const MYSQL_CLIENT_CODES_OF_A_LOST_CONNECTION = [
        'CR_CONNECTION_ERROR' => 2002,
        'CR_CONN_HOST_ERROR' => 2003,
        'CR_SERVER_GONE_ERROR' => 2006,
        'CR_SERVER_LOST' => 2013,
    ];

    private const SQLITE_CODES_OF_AN_UNAVAILABLE_FILE = [
        'SQLITE_BUSY' => 5,
        'SQLITE_LOCKED' => 6,
        'SQLITE_READONLY' => 8,
        'SQLITE_IOERR' => 10,
        'SQLITE_FULL' => 13,
        'SQLITE_CANTOPEN' => 14,
    ];

    private const SQLITE_MESSAGES_OF_A_SCHEMA_NOT_MIGRATED = ['no such table:', 'no such column:'];

    /**
     * Whether the database could not be reached or the deployment left it unfinished, which is never
     * the request's doing: only these listed failures. Any other, whatever its state (a value that
     * does not fit, a constraint, a statement cancelled or a transaction aborted because of one, a
     * state no list here names), is the request's to answer for, as a 400.
     */
    private static function databaseIsUnavailable(PDOException $e): bool
    {
        $errorInfo = $e->errorInfo ?? [];
        $state = strtoupper((string) ($errorInfo[0] ?? $e->getCode()));
        $driverCode = $errorInfo[1] ?? (is_int($e->getCode()) ? $e->getCode() : null);
        $driverMessage = (string) ($errorInfo[2] ?? '');

        if (in_array(substr($state, 0, 2), self::SQLSTATE_CLASSES_OF_AN_UNREACHABLE_DATABASE, true)
            || in_array($state, self::SQLSTATES_OF_A_DATABASE_SHUTTING_DOWN, true)
            || in_array($state, self::SQLSTATES_OF_A_SCHEMA_NOT_MIGRATED, true)) {
            return true;
        }
        if (in_array($driverCode, self::MYSQL_CLIENT_CODES_OF_A_LOST_CONNECTION, true)) {
            return true;
        }
        if ($state !== 'HY000') {
            return false;
        }
        if (in_array($driverCode, self::SQLITE_CODES_OF_AN_UNAVAILABLE_FILE, true)) {
            return true;
        }
        foreach (self::SQLITE_MESSAGES_OF_A_SCHEMA_NOT_MIGRATED as $prefix) {
            if (str_starts_with($driverMessage, $prefix)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Handler::render() rewrites certain framework exceptions (a missing Eloquent model, a failed
     * policy check) into equivalent HTTP exceptions before this callback ever runs, so they only
     * ever reach us here as an HttpExceptionInterface — name by the status code that survives
     * that rewrite, not by the original (already-lost) exception class. Its headers are kept: a
     * throttled request's Retry-After is how a client knows when to try again.
     *
     * @param array<string, mixed> $headers
     */
    private function errorForStatus(int $status, string $message, array $headers): JsonResponse
    {
        return match ($status) {
            401 => $this->error(401, 'UnauthorizedError', 'Missing or invalid credentials', headers: $headers),
            403 => $this->error(403, 'ForbiddenError', 'Forbidden', headers: $headers),
            404 => $this->error(404, 'NotFoundError', 'Not Found', headers: $headers),
            429 => $this->error(429, 'RateLimitError', 'Too many requests, please try again later.', headers: $headers),
            default => $this->error($status, 'HttpError', $message !== '' ? $message : 'Error', headers: $headers),
        };
    }

    /**
     * Strapi's error body: `data` is always null and `details` always an object.
     *
     * @param array<string, mixed> $headers
     */
    private function error(int $status, string $name, string $message, array $details = [], array $headers = []): JsonResponse
    {
        $details = $details === [] ? new \stdClass() : $details;

        $body = ['data' => null, 'error' => ['status' => $status, 'name' => $name, 'message' => $message, 'details' => $details]];

        return response()->json($body, $status, $headers);
    }
}
