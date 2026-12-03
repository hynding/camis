<?php

declare(strict_types=1);

namespace App\Casts;

use Illuminate\Contracts\Database\Eloquent\CastsAttributes;
use Illuminate\Database\Eloquent\Casts\Json;
use Illuminate\Database\Eloquent\JsonEncodingException;
use Illuminate\Database\Eloquent\Model;

/**
 * A json field's column. It reads and writes as Laravel's array cast does, but is not one of
 * Eloquent's own casts, so Eloquent tells whether the field changed by its stored text: it compared
 * the array cast's arrays, in which `{}` is `[]` and `{"0":"a"}` is `["a"]`, took a change between
 * them for none, and a save left it out.
 *
 * @implements CastsAttributes<mixed, mixed>
 */
final class JsonCast implements CastsAttributes
{
    /** An object written (a `{}` kept as one) is encoded at once, not held to be read back as itself. */
    public bool $withoutObjectCaching = true;

    public function get(Model $model, string $key, mixed $value, array $attributes): mixed
    {
        return $value === null || $value === '' ? null : Json::decode($value, true);
    }

    public function set(Model $model, string $key, mixed $value, array $attributes): ?string
    {
        if ($value === null) {
            return null;
        }
        $json = Json::encode($value);
        if (! is_string($json)) {
            throw JsonEncodingException::forAttribute($model, $key, json_last_error_msg());
        }

        return $json;
    }
}
