<?php

declare(strict_types=1);

namespace App\Models\Concerns;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;

/**
 * What deleting this entry does to the entries whose relation links to it (a relation's onDelete):
 * `restrict` refuses the delete with 409 while any links to it, and `cascade` deletes each of them
 * first, through its own model, so its files, links and own dependents go with it. A cascade
 * deletes them whatever the caller may do to them: the option makes them part of this entry. Every
 * version and locale of a dependent counts. The delete runs in a transaction, so a refused or
 * failed one leaves everything as it was; the foreign key states the same rule as a last guard.
 */
trait GuardsDependents
{
    /**
     * Each relation into this type that restricts or cascades its delete.
     *
     * @return list<array{class-string<Model>, string, 'restrict'|'cascade'}>
     */
    abstract protected static function dependents(): array;

    protected static function bootGuardsDependents(): void
    {
        static::deleting(function (Model $entry): void {
            foreach (static::dependents() as [$model, $column, $onDelete]) {
                $linked = $model::query()->withoutGlobalScopes()->where($column, $entry->getKey());
                if ($onDelete === 'restrict' && $linked->exists()) {
                    throw new ConflictHttpException('This entry cannot be deleted while other entries link to it.');
                }
                if ($onDelete === 'cascade') {
                    $linked->get()->each(fn (Model $dependent) => $dependent->delete());
                }
            }
        });
    }

    public function delete(): ?bool
    {
        return DB::transaction(fn (): ?bool => parent::delete());
    }
}
