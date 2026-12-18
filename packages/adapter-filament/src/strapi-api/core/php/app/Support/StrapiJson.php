<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Request;
use stdClass;

/**
 * A json field's value as it was sent and stored. PHP decodes a JSON object to an array, in which
 * `{}` and `[]` are the same empty array and an object whose keys run 0, 1, ... is a list, so both
 * would be answered as lists, where Strapi answers the object. Here such an object stays an object
 * (stdClass); any other object is an array, as Laravel's array cast reads it, and a list a list.
 */
final class StrapiJson
{
    /** A json column's value from its stored text; one the row was not read with is null. */
    public static function read(Model $row, string $column): mixed
    {
        $stored = $row->getAttributes()[$column] ?? null;

        return is_string($stored) ? self::decode($stored) : $stored;
    }

    public static function decode(string $text): mixed
    {
        return self::kept(json_decode($text));
    }

    /**
     * The request's `data` as `(array) $request->input('data', [])` reads it, with the value of each
     * json field at $paths (a serializer's JSON) as the body sent it.
     *
     * @param list<list<string|array{__component: string}>> $paths
     * @return array<array-key, mixed>
     */
    public static function data(Request $request, array $paths): array
    {
        $data = (array) $request->input('data', []);
        $body = $request->isJson() ? json_decode($request->getContent()) : null;

        return $body instanceof stdClass && property_exists($body, 'data') ? self::restore($data, $body->data, $paths) : $data;
    }

    /**
     * $data, decoded with its objects as arrays, with the value at each of $paths taken back from
     * $sent, the same JSON decoded with its objects as objects. In a path, `*` is each item of a
     * list and ['__component' => uid] each item of a dynamic zone that is that component.
     *
     * @param array<array-key, mixed> $data
     * @param list<list<string|array{__component: string}>> $paths
     * @return array<array-key, mixed>
     */
    public static function restore(array $data, mixed $sent, array $paths): array
    {
        foreach ($paths as $path) {
            $data = self::restoreAt($data, $sent, $path);
        }

        return $data;
    }

    /**
     * @param array<array-key, mixed> $value
     * @param list<string|array{__component: string}> $path
     * @return array<array-key, mixed>
     */
    private static function restoreAt(array $value, mixed $sent, array $path): array
    {
        $members = self::members($sent);
        $segment = array_shift($path);
        if ($members === null || $segment === null) {
            return $value;
        }
        $keys = is_string($segment) && $segment !== '*' ? [$segment] : array_keys($value);
        foreach ($keys as $key) {
            if (! array_key_exists($key, $value) || ! array_key_exists($key, $members)) {
                continue;
            }
            $member = $value[$key];
            if (is_array($segment) && (! is_array($member) || ($member['__component'] ?? null) !== $segment['__component'])) {
                continue;
            }
            if ($path === []) {
                $value[$key] = self::restoreValue($member, $members[$key]);
            } elseif (is_array($member)) {
                $value[$key] = self::restoreAt($member, $members[$key], $path);
            }
        }

        return $value;
    }

    /**
     * $value with each object $sent holds kept an object where its array would read as a list, and
     * each number past a double (1e400, which PHP decodes to INF) null, as JavaScript's JSON writes
     * the Infinity it decodes it to: Strapi stores the entry so.
     */
    private static function restoreValue(mixed $value, mixed $sent): mixed
    {
        if (is_float($value) && ! is_finite($value)) {
            return null;
        }
        $members = self::members($sent);
        if (! is_array($value) || $members === null) {
            return $value;
        }
        foreach ($value as $key => $member) {
            if (array_key_exists($key, $members)) {
                $value[$key] = self::restoreValue($member, $members[$key]);
            }
        }

        return $sent instanceof stdClass && array_is_list($value) ? (object) $value : $value;
    }

    /**
     * A decoded object's or list's members, keyed as an array keys them (a key "0" is 0).
     *
     * @return array<array-key, mixed>|null
     */
    private static function members(mixed $sent): ?array
    {
        return match (true) {
            $sent instanceof stdClass => get_object_vars($sent),
            is_array($sent) => $sent,
            default => null,
        };
    }

    /** A value decoded with its objects as objects, each an array but where that would read as a list. */
    private static function kept(mixed $value): mixed
    {
        if (is_array($value)) {
            return array_map(self::kept(...), $value);
        }
        if (! $value instanceof stdClass) {
            return $value;
        }
        $members = array_map(self::kept(...), (array) $value);

        return array_is_list($members) ? (object) $members : $members;
    }
}
