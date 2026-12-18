<?php

declare(strict_types=1);

namespace App\Support;

use Closure;
use Filament\Facades\Filament;
use Filament\Forms\Components\Select;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\Relations\HasOneOrMany;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\ValidationException;

/**
 * A relation picked in the admin on its side that holds no key (a one-to-many's many, a
 * one-to-one's inverse), as Strapi's edit view links entries from either side of a relation. The
 * linked rows are read in link order; a save writes their keys one by one: each row picked that
 * was not linked joins the end of the list (its link order, where its type keeps one, as Strapi's
 * relation picker appends), and each row taken off is unlinked. Only the link changes: the rows'
 * own timestamps and events are left alone. Yet moving a row changes its key, so it is an update
 * of that row: each row linked or unlinked must be one the account may update, before the write
 * and again as written (a condition reading the link), or nothing is written.
 *
 * $narrow keeps to the rows a link is made on (a draft-and-publish type's drafts, a localized
 * type's rows in the entry's locale).
 */
final class InverseLinks
{
    /** @return list<int|string>|int|string|null the linked rows' keys; one key, or none, for a one-to-one */
    public static function linked(HasOneOrMany $relation, ?Closure $narrow = null): array|int|string|null
    {
        $related = $relation->getRelated();
        $query = self::rows($relation, $narrow)->where($relation->getForeignKeyName(), $relation->getParentKey());
        $order = self::orderColumn($relation);
        if ($order !== null) {
            $wrapped = $query->getQuery()->getGrammar()->wrap($order);
            $query->orderByRaw("CASE WHEN {$wrapped} IS NULL THEN 1 ELSE 0 END")->orderBy($order);
        }
        /** @var list<int|string> $keys */
        $keys = $query->orderBy($related->getKeyName())->pluck($related->getKeyName())->all();

        return $relation instanceof HasOne ? ($keys[0] ?? null) : $keys;
    }

    /**
     * Links the rows the picker holds and unlinks the others, in one transaction. A required key
     * cannot be emptied, so taking a row off is refused there: it has to be linked elsewhere first.
     *
     * @throws ValidationException when a required link would be taken off, or a row moved is one
     *                             the account may not update, before or after the move
     */
    public static function sync(Select $component, HasOneOrMany $relation, mixed $state, ?Closure $narrow = null, bool $required = false): void
    {
        $keyName = $relation->getRelated()->getKeyName();
        $foreignKey = $relation->getForeignKeyName();
        $parent = $relation->getParentKey();
        $order = self::orderColumn($relation);
        $picked = array_values(array_unique(array_map(
            fn (mixed $key): string => (string) $key,
            array_filter(is_array($state) ? $state : [$state], fn (mixed $key): bool => is_int($key) || (is_string($key) && $key !== '')),
        )));

        $dropped = self::rows($relation, $narrow)->where($foreignKey, $parent)->whereNotIn($keyName, $picked)->pluck($keyName)->all();
        if ($dropped !== [] && $required) {
            throw ValidationException::withMessages([
                $component->getStatePath() => 'An entry cannot be left without this relation: link it to another one from its own page first.',
            ]);
        }
        // The rows picked that are linked elsewhere or nowhere, in the order picked.
        $linkedElsewhere = array_map('strval', self::rows($relation, $narrow)->whereKey($picked)
            ->where(fn (Builder $query) => $query->whereNull($foreignKey)->orWhere($foreignKey, '!=', $parent))
            ->pluck($keyName)->all());
        $added = array_values(array_filter($picked, fn (string $key): bool => in_array($key, $linkedElsewhere, true)));
        $moved = [...$dropped, ...$added];
        self::mayUpdate($component, $relation, $moved);

        DB::transaction(function () use ($component, $relation, $narrow, $keyName, $foreignKey, $parent, $order, $dropped, $added, $moved): void {
            if ($dropped !== []) {
                self::rows($relation, $narrow)->whereIn($keyName, $dropped)->toBase()->update([$foreignKey => null] + ($order === null ? [] : [$order => null]));
            }
            foreach ($added as $key) {
                $values = [$foreignKey => $parent];
                if ($order !== null) {
                    $values[$order] = (float) (self::rows($relation, null)->where($foreignKey, $parent)->max($order) ?? 0) + 1;
                }
                self::rows($relation, $narrow)->whereKey($key)->toBase()->update($values);
            }
            self::mayUpdate($component, $relation, $moved);
        });
    }

    /**
     * Refuses unless the account may update each of the rows (read as they are now), as the admin's
     * own edit page checks an entry. A type with no policy (a project without roles), or none
     * deciding updates, has nothing to decide on a row.
     *
     * @param  list<int|string>  $keys
     *
     * @throws ValidationException naming the picker
     */
    private static function mayUpdate(Select $component, HasOneOrMany $relation, array $keys): void
    {
        $policy = Gate::getPolicyFor($relation->getRelated());
        if ($keys === [] || $policy === null || ! method_exists($policy, 'update')) {
            return;
        }
        $gate = Gate::forUser(Filament::auth()->user());
        foreach ($relation->getRelated()->newQuery()->whereKey($keys)->get() as $row) {
            if ($gate->denies('update', $row)) {
                throw ValidationException::withMessages([
                    $component->getStatePath() => 'This action is unauthorized: an entry it links or unlinks is one you may not update.',
                ]);
            }
        }
    }

    /** @return Builder<Model> the related type's rows a link is made on */
    private static function rows(HasOneOrMany $relation, ?Closure $narrow): Builder
    {
        $query = $relation->getRelated()->newQuery();
        if ($narrow !== null) {
            $narrow($query);
        }

        return $query;
    }

    /** The column keeping the related rows' order in the list they join (Strapi's `<field>_ord`), if their type keeps one. */
    private static function orderColumn(HasOneOrMany $relation): ?string
    {
        $related = $relation->getRelated();
        $orders = defined($related::class.'::LINK_ORDERS') ? constant($related::class.'::LINK_ORDERS') : [];

        return is_array($orders) && is_string($orders[$relation->getForeignKeyName()] ?? null) ? $orders[$relation->getForeignKeyName()] : null;
    }
}
