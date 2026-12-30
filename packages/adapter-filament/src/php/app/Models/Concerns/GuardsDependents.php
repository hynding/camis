<?php

declare(strict_types=1);

namespace App\Models\Concerns;

use ArrayObject;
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
 *
 * A soft-deleting entry's delete keeps its row: only deleting it for good restricts or cascades.
 *
 * Cascades may form a cycle (a task whose parent's parent is itself, two types each cascading from
 * the other): one delete reaches each entry once, so it ends.
 */
trait GuardsDependents
{
    /**
     * The entries the delete this one is part of has reached, by model class and key; shared along
     * its cascade.
     *
     * @var ArrayObject<string, true>|null
     */
    private ?ArrayObject $reachedByDelete = null;

    /**
     * Each relation into this type that restricts or cascades its delete.
     *
     * @return list<array{class-string<Model>, string, 'restrict'|'cascade'}>
     */
    abstract protected static function dependents(): array;

    /** @param ArrayObject<string, true> $reached */
    public function joinDelete(ArrayObject $reached): void
    {
        $this->reachedByDelete = $reached;
    }

    private static function reachedKey(Model $entry): string
    {
        return $entry::class.':'.$entry->getKey();
    }

    protected static function bootGuardsDependents(): void
    {
        static::deleting(function (Model $entry): void {
            /** @var self $entry */
            // A soft delete keeps the row, so every link to it still holds: the rule waits for the
            // delete for good (forceDelete), which fires this again.
            if (method_exists($entry, 'isForceDeleting') && ! $entry->isForceDeleting()) {
                return;
            }
            $reached = $entry->reachedByDelete ??= new ArrayObject();
            $reached[self::reachedKey($entry)] = true;
            foreach (static::dependents() as [$model, $column, $onDelete]) {
                $linked = $model::query()->withoutGlobalScopes()->where($column, $entry->getKey());
                if ($onDelete === 'restrict' && $linked->exists()) {
                    throw new ConflictHttpException('This entry cannot be deleted while other entries link to it.');
                }
                if ($onDelete === 'cascade') {
                    $linked->get()->each(function (Model $dependent) use ($reached): void {
                        // One this delete has reached is being deleted already, further up.
                        if (isset($reached[self::reachedKey($dependent)])) {
                            return;
                        }
                        if (method_exists($dependent, 'joinDelete')) {
                            $dependent->joinDelete($reached);
                        }
                        $dependent->delete();
                    });
                }
            }
        });
    }

    public function delete(): ?bool
    {
        try {
            return DB::transaction(fn (): ?bool => parent::delete());
        } finally {
            // A delete that failed was rolled back: the next one reaches everything again.
            $this->reachedByDelete = null;
        }
    }
}
