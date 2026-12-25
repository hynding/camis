<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Contracts\Container\Container;
use Illuminate\Contracts\Debug\ExceptionHandler;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Exceptions\Handler;
use PDOException;
use Throwable;

/**
 * Reports a failed query without its values. Laravel writes them into the statement an exception
 * quotes, and MySQL and PostgreSQL quote the one they refused, so a failed insert put an address
 * or a password's hash in the log. What is left says what failed and where: the state and the
 * driver's code, the connection, and the statement with its placeholders.
 *
 * The exception itself is changed, before the first reporter is given it, so an error tracker and a
 * log alike get no more; an exception that wraps one and repeats its message loses them too. What a
 * failure to connect says is kept: no query had been sent.
 */
final class CamisFailedQueries
{
    /** PDO's own words for a state and the driver's code, up to where the driver's text begins. */
    private const DESCRIBED = '/^SQLSTATE\[\w+\]: [^:]+: \d+/';

    private const FAILED_TO_CONNECT = '/^SQLSTATE\[\w+\] \[\d+\] /';

    /** What StrapiErrors tells a SQLite database not yet migrated by, up to the name. */
    private const NOT_MIGRATED = '/^no such (?:table|column):/';

    /** As the handler resolves and so ahead of every reporter, those of bootstrap/app.php included. */
    public static function register(Container $app): void
    {
        $app->resolving(ExceptionHandler::class, static function (object $handler): void {
            if ($handler instanceof Handler) {
                $handler->reportable(static function (Throwable $error): void {
                    self::forget($error);
                });
            }
        });
    }

    /** Takes the values out of $error and of every exception it wraps. */
    public static function forget(Throwable $error): void
    {
        $said = [];
        for ($link = $error; $link !== null; $link = $link->getPrevious()) {
            $message = $link instanceof PDOException ? self::described($link) : $link->getMessage();
            if ($message !== $link->getMessage()) {
                $said[$link->getMessage()] = $message;
            }
        }
        if ($said === []) {
            return;
        }
        // The longest first: a query's message begins with its driver's.
        uksort($said, static fn (string $a, string $b): int => strlen($b) <=> strlen($a));
        for ($link = $error; $link !== null; $link = $link->getPrevious()) {
            self::set($link, \Exception::class, 'message', $said[$link->getMessage()] ?? strtr($link->getMessage(), $said));
            if ($link instanceof QueryException) {
                self::set($link, QueryException::class, 'bindings', []);
                self::set($link, QueryException::class, 'sql', self::statement($link));
            }
            if ($link instanceof PDOException && isset($link->errorInfo[2])) {
                $text = (string) $link->errorInfo[2];
                $link->errorInfo[2] = preg_match(self::NOT_MIGRATED, $text, $kept) === 1 ? $kept[0] : null;
            }
        }
    }

    private static function described(PDOException $error): string
    {
        // A query's message begins with its driver's, to which Laravel adds the statement.
        $driver = $error instanceof QueryException ? (string) $error->getPrevious()?->getMessage() : $error->getMessage();
        if (preg_match(self::FAILED_TO_CONNECT, $driver) !== 1) {
            $driver = preg_match(self::DESCRIBED, $driver, $described) === 1 ? $described[0] : "SQLSTATE[{$error->getCode()}]";
        }

        return $error instanceof QueryException
            ? "{$driver} (Connection: {$error->getConnectionName()}, SQL: ".self::statement($error).')'
            : $driver;
    }

    /**
     * The statement as the query builder writes it, its values bound to placeholders: a number
     * written into it shows as one too. One that may hold another literal is withheld but for its
     * first word: no masking reads every dialect's strings.
     */
    private static function statement(QueryException $error): string
    {
        $sql = $error->getSql();
        $driver = config('database.connections.'.explode('::', $error->getConnectionName())[0].'.driver');
        // To PostgreSQL and SQLite a name may stand in double quotes; to MySQL what does is a string.
        $rest = in_array($driver, ['mysql', 'mariadb'], true) ? $sql : (string) preg_replace('/"[A-Za-z_][A-Za-z0-9_]*"/', '', $sql);
        if (preg_match('/[\'"$#]|--|\/\*/', $rest) !== 1) {
            return (string) preg_replace('/(?<![\w$])\d[\w.]*/', '?', $sql);
        }
        $verb = preg_match('/^\s*([A-Za-z]+)/', $sql, $word) === 1 ? strtolower($word[1]).' ' : '';

        return "{$verb}[statement withheld: it may hold a value]";
    }

    /** @param class-string $class */
    private static function set(Throwable $error, string $class, string $property, mixed $value): void
    {
        // An Error that wraps a failed query keeps its message in a class of its own.
        if ($error instanceof $class) {
            (new \ReflectionProperty($class, $property))->setValue($error, $value);
        } elseif ($property === 'message') {
            (new \ReflectionProperty(\Error::class, $property))->setValue($error, $value);
        }
    }
}
