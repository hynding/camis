<?php

declare(strict_types=1);

namespace App\Casts;

use Illuminate\Contracts\Database\Eloquent\CastsAttributes;
use Illuminate\Database\Eloquent\Model;

/**
 * A text stated as trimmed: stored, whatever writes it, without the white space and invisible
 * characters at its ends, and as null (no value) where it holds nothing else. They are the ones
 * Laravel's Str::trim takes off, written out here so that they do not follow Laravel's release:
 * every camis target takes off the same ones.
 *
 * @implements CastsAttributes<mixed, mixed>
 */
final class TrimmedText implements CastsAttributes
{
    private const BLANK = '\x{0}\x{9}-\x{D}\x{20}\x{85}\x{A0}\x{AD}\x{34F}\x{61C}\x{115F}\x{1160}\x{1680}\x{17B4}\x{17B5}\x{180E}\x{2000}-\x{200F}\x{2028}\x{2029}\x{202F}\x{205F}-\x{2065}\x{206A}-\x{206F}\x{2800}\x{3000}\x{3164}\x{FEFF}\x{FFA0}\x{1D159}\x{1D173}-\x{1D17A}\x{E0020}';

    /** The value as the field takes it; one that is no text is left to the field's checks. */
    public static function of(mixed $value): mixed
    {
        // Text that is not UTF-8 is refused by what stores it.
        if (! is_string($value) || ! mb_check_encoding($value, 'UTF-8')) {
            return $value;
        }
        $text = (string) preg_replace('~^['.self::BLANK.']++~u', '', $value);
        // Character by character from the end: an expression would search a long text's inside too.
        for ($end = strlen($text); $end > 0; $end = $start) {
            $start = $end - 1;
            while ((ord($text[$start]) & 0xC0) === 0x80) {
                $start--;
            }
            if (preg_match('~^['.self::BLANK.']$~Du', substr($text, $start, $end - $start)) !== 1) {
                return substr($text, 0, $end);
            }
        }

        return null;
    }

    public function get(Model $model, string $key, mixed $value, array $attributes): mixed
    {
        return $value;
    }

    public function set(Model $model, string $key, mixed $value, array $attributes): mixed
    {
        return self::of($value);
    }
}
