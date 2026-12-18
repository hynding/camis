<?php

declare(strict_types=1);

namespace App\Support;

/**
 * A json field's value as the text the admin edits, and back. Objects stay objects (`{}` is not
 * `[]`), so saving an entry stores exactly the value it was shown.
 */
final class JsonText
{
    public static function toText(mixed $value): ?string
    {
        return $value === null
            ? null
            : (string) json_encode($value, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION);
    }

    /** Text that is not JSON is kept as it is, for validation to refuse. */
    public static function fromText(mixed $text): mixed
    {
        if (! is_string($text) || trim($text) === '') {
            return null;
        }

        return json_validate($text) ? self::finite(json_decode($text)) : $text;
    }

    /**
     * Each number past a double (1e400, which PHP decodes to INF) as null, as the API stores it:
     * JavaScript's JSON writes the Infinity it reads there as null, and PHP cannot encode INF.
     */
    private static function finite(mixed $value): mixed
    {
        if (is_float($value)) {
            return is_finite($value) ? $value : null;
        }
        if ($value instanceof \stdClass) {
            foreach (get_object_vars($value) as $key => $member) {
                $value->{$key} = self::finite($member);
            }

            return $value;
        }

        return is_array($value) ? array_map(self::finite(...), $value) : $value;
    }
}
