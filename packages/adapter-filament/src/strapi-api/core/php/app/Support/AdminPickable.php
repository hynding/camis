<?php

declare(strict_types=1);

namespace App\Support;

use Filament\Facades\Filament;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\Relation;

/**
 * What an admin picker of a type some admin role reads only under a condition offers: the entries
 * the account reads (the model's forAdmin scope, as the Content Manager lists them), and the ones
 * the entry being edited already links, so a save that leaves a link untouched keeps it although
 * the account cannot read its target. Such a target is shown as HIDDEN, never by its title, and a
 * search finds only readable entries, so nothing about it shows but that the link exists.
 */
final class AdminPickable
{
    public const HIDDEN = 'An entry you cannot read';

    /**
     * The rows offered for `$record`'s `$relation` ($record being the entry, or the component item,
     * holding it): readable ones, and while nothing is searched, the ones it already links.
     *
     * @param  Builder<Model>  $query
     * @return Builder<Model>
     */
    public static function query(Builder $query, ?string $search, ?Model $record, string $relation): Builder
    {
        $held = $search === null ? self::held($record, $relation) : [];
        $key = $query->getModel()->getQualifiedKeyName();

        return $query->where(fn (Builder $query) => self::readable($query)
            ->when($held !== [], fn (Builder $query) => $query->orWhereIn($key, $held)));
    }

    /** An offered row's label: its title where the account reads it, else HIDDEN. */
    public static function label(Model $entry, string $title): string
    {
        $readable = self::readable($entry->newQuery()->whereKey($entry->getKey()))->exists();

        return $readable ? (string) $entry->getAttribute($title) : self::HIDDEN;
    }

    /**
     * A dynamic zone item's options, as [key => label]: the readable rows of `$query`, and those
     * of `$held` it holds, labelled HIDDEN.
     *
     * @param  Builder<Model>  $query
     * @param  list<int|string>  $held
     * @return array<int|string, string>
     */
    public static function options(Builder $query, array $held, string $title): array
    {
        $key = $query->getModel()->getKeyName();
        /** @var array<int|string, string> $readable */
        $readable = self::readable(clone $query)->pluck($title, $key)->all();
        $hidden = $held === [] ? [] : (clone $query)->whereKey($held)->pluck($key)->all();
        foreach ($hidden as $id) {
            $readable[$id] ??= self::HIDDEN;
        }

        return $readable;
    }

    /**
     * The keys the zone item (or the repeatable's item inside it) whose picker is at `$statePath`
     * holds there, as stored: the item the zone's form field `$zone` names in that path (the
     * segment after it, never a key deeper down), an item of `$uid` read back by
     * `StrapiZones::builder` and keyed by its stored row, so another item of the zone is never
     * offered the links this one holds. A new item holds none.
     *
     * @param  array<string, array<string, mixed>>  $members
     * @return list<int|string>
     */
    public static function zoneHeld(?Model $record, array $members, string $zone, string $uid, string $statePath): array
    {
        $path = explode('.', $statePath);
        $field = array_pop($path);
        $at = self::zoneItemAt($path, $zone);
        $item = $at === null ? null : (StrapiZones::builder($record, $members)[$path[$at]] ?? null);
        if (! is_array($item) || ($item['type'] ?? null) !== $uid) {
            return [];
        }
        $node = $item['data'] ?? [];
        // The item's data, then the path through the repeatables inside it.
        foreach (array_slice($path, $at + 2) as $step) {
            $node = is_array($node) ? ($node[$step] ?? null) : null;
        }

        return is_array($node) ? self::keys($node[$field] ?? null) : [];
    }

    /**
     * Where in a picker's state path its zone item's key sits: the first segment after the zone's
     * field that is followed by the item's 'data'.
     *
     * @param  list<string>  $path
     */
    private static function zoneItemAt(array $path, string $zone): ?int
    {
        foreach ($path as $at => $segment) {
            if ($segment === $zone && isset($path[$at + 1]) && ($path[$at + 2] ?? null) === 'data') {
                return $at + 1;
            }
        }

        return null;
    }

    /**
     * The model's forAdmin scope for the signed-in account.
     *
     * @param  Builder<Model>  $query
     * @return Builder<Model>
     */
    private static function readable(Builder $query): Builder
    {
        return $query->scopes(['forAdmin' => [Filament::auth()->user()]]);
    }

    /** @return list<int|string> the keys `$record` links through `$relation`, as stored */
    private static function held(?Model $record, string $relation): array
    {
        if ($record === null || ! $record->exists) {
            return [];
        }
        $link = $record->{$relation}();
        if (! $link instanceof Relation) {
            return [];
        }
        if ($link instanceof BelongsTo) {
            $key = $record->getOriginal($link->getForeignKeyName());

            return is_int($key) || is_string($key) ? [$key] : [];
        }

        return array_values($link->pluck($link->getRelated()->getQualifiedKeyName())->all());
    }

    /** @return list<int|string> the keys a picker's stored value holds */
    private static function keys(mixed $value): array
    {
        return array_values(array_filter(is_array($value) ? $value : [$value], fn (mixed $key): bool => is_int($key) || is_string($key)));
    }
}
