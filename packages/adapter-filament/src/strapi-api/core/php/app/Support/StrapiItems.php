<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

final class StrapiItems
{
    /**
     * Replaces the items $items holds with $rows. With $oneByOne the old items are deleted one at
     * a time, so the files they (or items inside them) link are unlinked with them.
     *
     * @param list<array<string, mixed>> $rows each item's columns, its resolved '__links' and its '__children'
     */
    public static function replace(HasMany $items, array $rows, bool $oneByOne): void
    {
        $oneByOne ? $items->get()->each->delete() : $items->delete();
        foreach ($rows as $row) {
            self::make($items, $row);
        }
    }

    /**
     * Writes $rows as the items $items holds, in the order sent, as Strapi writes a repeatable: an
     * item sent with its id is kept and changed (what it leaves out stays), one sent without is
     * made, and the items not sent go (one at a time with $oneByOne, so their files are unlinked
     * with them). An id that is not one of the held items' is refused, and nothing is written.
     *
     * @param list<array<string, mixed>> $rows each item's place, id, columns, resolved '__links' and '__children'
     */
    public static function sync(HasMany $items, array $rows, bool $oneByOne, string $key): void
    {
        $held = $items->get()->keyBy(fn (Model $item): string => (string) $item->getKey());
        $kept = [];
        foreach ($rows as $row) {
            if (isset($row['id'])) {
                if (! $held->has((string) $row['id'])) {
                    throw new StrapiError(400, 'ApplicationError', "Some of the provided components in {$key} are not related to the entity");
                }
                $kept[(string) $row['id']] = true;
            }
        }
        $gone = $held->reject(fn (Model $item, string $id): bool => isset($kept[$id]));
        if ($oneByOne) {
            $gone->each->delete();
        } elseif ($gone->isNotEmpty()) {
            $items->getRelated()->newQuery()->whereKey($gone->keys()->all())->delete();
        }
        foreach ($rows as $row) {
            $id = $row['id'] ?? null;
            unset($row['id']);
            $columns = array_diff_key($row, ['__links' => true, '__children' => true]);
            $item = $id === null
                ? $items->make(array_filter($columns, fn ($v) => $v !== null))
                : $held->get((string) $id)->fill($columns);
            self::write($item, $row);
        }
    }

    /** One item: its columns, its links and the items inside it. */
    public static function make(HasMany $items, array $row): Model
    {
        $item = $items->make(array_diff_key($row, ['__links' => true, '__children' => true]));
        self::write($item, $row);

        return $item;
    }

    /** Saves an item made or kept, with the links and nested items its row names. */
    public static function write(Model $item, array $row): void
    {
        $links = $row['__links'] ?? [];
        StrapiRelations::associate($item, $links);
        $item->save();
        StrapiRelations::link($item, $links);
        foreach ($row['__children'] ?? [] as $relation => $rows) {
            self::sync($item->{$relation}(), $rows, true, $relation);
        }
    }
}
