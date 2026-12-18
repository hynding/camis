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
     * The keys a dynamic zone of `$record` holds in `$field` of its `$uid` items (and of the
     * repeatables inside them), as stored: what the edited entry links there now.
     *
     * @param  array<string, array<string, mixed>>  $members
     * @return list<int|string>
     */
    public static function zoneHeld(?Model $record, array $members, string $uid, string $field): array
    {
        $items = array_filter(StrapiZones::builder($record, $members), fn (array $item): bool => $item['type'] === $uid);

        return array_values(array_unique(self::collect(array_column($items, 'data'), $field)));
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

    /**
     * @param  array<mixed>  $state
     * @return list<int|string>
     */
    private static function collect(array $state, string $field): array
    {
        $found = [];
        foreach ($state as $name => $value) {
            if ($name === $field) {
                foreach (is_array($value) ? $value : [$value] as $key) {
                    if (is_int($key) || is_string($key)) {
                        $found[] = $key;
                    }
                }
            } elseif (is_array($value)) {
                array_push($found, ...self::collect($value, $field));
            }
        }

        return $found;
    }
}
