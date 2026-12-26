<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Illuminate\Database\DetectsConcurrencyErrors;
use Illuminate\Support\Facades\DB;

/**
 * An account's row, held while what rests on its credentials is written (issue #159): a sign-in's
 * token, a change that proved the old password. Whoever holds it also writes it where a database
 * would let a transaction go on from a snapshot of its own, so one that began before (a project's
 * own, or any where PostgreSQL's default isolation is repeatable read) is refused by the database
 * rather than ending only the sessions it can see.
 */
final class CamisAccountRow
{
    use DetectsConcurrencyErrors;

    private const UNDONE = 'The account was changed at the same time: try again';

    /**
     * Runs $work in a transaction that reads what is committed as it goes. What the database refuses
     * because another change of the same rows was at work is answered as a request to try again; in
     * a transaction of the caller's own both are the caller's, and that refusal ends it.
     */
    public static function transaction(\Closure $work): mixed
    {
        $connection = DB::connection();
        if ($connection->transactionLevel() > 0) {
            return DB::transaction($work);
        }
        try {
            return DB::transaction(static function () use ($connection, $work): mixed {
                if ($connection->getDriverName() === 'pgsql') {
                    $connection->statement('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
                }

                return $work();
            });
        } catch (\PDOException $error) {
            throw (new self())->causedByConcurrencyError($error)
                ? new StrapiError(400, 'ApplicationError', self::UNDONE)
                : $error;
        }
    }

    /** Whether transaction() answered so work the database undid, which may be begun again. */
    public static function undone(StrapiError $error): bool
    {
        return $error->getMessage() === self::UNDONE;
    }

    /** Locks the account's row until the transaction ends: its password and address, or null when there is none. */
    public static function lock(int|string $id): ?object
    {
        $row = DB::table((new User())->getTable())->where('id', $id);
        // On PostgreSQL for the snapshots of others. SQLite has no row locks: a transaction that has
        // only read cannot go on to write once another wrote, so this one takes the database's
        // write lock with its first statement. MySQL's locking reads see the latest row at any level.
        if (in_array(DB::connection()->getDriverName(), ['pgsql', 'sqlite'], true)) {
            (clone $row)->update(['id' => $id]);
        }

        return $row->lockForUpdate()->first(['password', 'email']);
    }
}
