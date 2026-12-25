<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * The stamps by which the Strapi project ends an account's sessions (its src/accounts/sessions.ts):
 * an account whose password or address has changed has a random one, and Strapi takes only a token
 * that carries it. This app signs and takes the same tokens on the same database, so it keeps to
 * the same stamps: its tokens carry them, it refuses those of another, and a change of the password
 * or address made here renews them. A Strapi project that keeps none (its table is not there) is
 * served as before.
 */
final class StrapiAccountStamps
{
    private const TABLE = 'camis_account_stamps';

    /** Where Strapi keeps its refresh sessions, when it issues them. */
    private const SESSIONS = 'strapi_sessions';

    /** The account's stamp, or null for one that has none, whose tokens carry none. */
    public static function current(int $id): ?string
    {
        $stamp = Schema::hasTable(self::TABLE) ? DB::table(self::TABLE)->where('account', $id)->value('stamp') : null;

        return is_string($stamp) ? $stamp : null;
    }

    /** What a new token for $user carries beside its id, or null when its password or address is no longer the one $user was read with. */
    public static function claims(User $user): ?array
    {
        return DB::transaction(static function () use ($user): ?array {
            $row = self::lock($user);
            if ($row === null || $row->password !== $user->getRawOriginal('password') || $row->email !== $user->getRawOriginal('email')) {
                return null;
            }
            $stamp = self::current((int) $user->getKey());

            return $stamp === null ? [] : ['stamp' => $stamp];
        });
    }

    public static function changing(User $user): bool
    {
        return $user->isDirty('password')
            || strtolower((string) $user->getAttribute('email')) !== strtolower((string) $user->getRawOriginal('email'));
    }

    /** Ends every session of the account, here and on Strapi, and takes back the codes mailed to it. */
    public static function renew(User $user): void
    {
        DB::transaction(static function () use ($user): void {
            self::lock($user);
            DB::table($user->getTable())->where('id', $user->getKey())->update(['reset_password_token' => null, 'confirmation_token' => null]);
            if (Schema::hasTable(self::TABLE)) {
                DB::table(self::TABLE)->updateOrInsert(['account' => $user->getKey()], ['stamp' => bin2hex(random_bytes(16))]);
            }
            if (Schema::hasTable(self::SESSIONS)) {
                DB::table(self::SESSIONS)->where('user_id', (string) $user->getKey())->where('origin', 'users-permissions')->delete();
            }
        });
    }

    /** Locks the account's row until the transaction ends. */
    private static function lock(User $user): ?object
    {
        $row = DB::table($user->getTable())->where('id', $user->getKey());
        // SQLite has no row locks: this takes the database's write lock with the first statement,
        // where a transaction that began by reading could not write once another had.
        if (DB::connection()->getDriverName() === 'sqlite') {
            (clone $row)->update(['id' => $user->getKey()]);
        }

        return $row->lockForUpdate()->first(['password', 'email']);
    }
}
