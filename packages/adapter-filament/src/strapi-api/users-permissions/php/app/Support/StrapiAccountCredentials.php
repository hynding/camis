<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Illuminate\Support\Facades\DB;

/**
 * An account's credentials are its password and its address. A write that changes either ends every
 * session and token of the account, whoever makes it, and takes back a code mailed before it.
 *
 * What rests on a credential it has checked (a sign-in's token, a change that proved the old
 * password, a code) locks the account's row and goes on only if the row still holds what was
 * checked (held), so a change either waits for it, and then ends what it made, or has already
 * refused it.
 */
final class StrapiAccountCredentials
{
    /** @var \WeakMap<object, true>|null The event dispatchers that announce a change. */
    private static ?\WeakMap $watched = null;

    /** Ends an account's sessions with every save of the User model that changes its credentials. */
    public static function watch(): void
    {
        $dispatcher = User::getEventDispatcher();
        self::$watched ??= new \WeakMap();
        if ($dispatcher === null || isset(self::$watched[$dispatcher])) {
            return;
        }
        self::$watched[$dispatcher] = true;
        // Before the write as well as after it: a save outside a transaction is seen between them.
        User::updating(static function (User $user): void {
            if (self::changing($user)) {
                self::withdraw($user);
            }
        });
        User::updated(static function (User $user): void {
            if (self::changing($user)) {
                self::withdraw($user);
            }
        });
        User::deleted(static fn (User $user) => StrapiSessions::end($user));
    }

    /** Writes $values to the account, ending its sessions in the same transaction if they change its credentials. */
    public static function save(User $user, array $values): void
    {
        // An app scaffolded before the provider that watches does not register it.
        self::watch();
        DB::transaction(static fn () => $user->forceFill($values)->save());
    }

    /** Locks the account's row until the transaction ends. False when there is none. */
    public static function lock(int|string $id): bool
    {
        return self::row($id) !== null;
    }

    /** Locks the account's row, and tells whether it still holds the password and address $user was read with. */
    public static function held(User $user): bool
    {
        $row = self::row($user->getKey());

        return $row !== null
            && $row->password === $user->getRawOriginal('password')
            && self::address($row->email) === self::address($user->getRawOriginal('email'));
    }

    /**
     * Runs $work in a transaction that holds the account's row, or returns false if its credentials
     * are no longer those $user was read with.
     */
    public static function whileHeld(User $user, \Closure $work): mixed
    {
        return DB::transaction(static fn (): mixed => self::held($user) ? $work() : false);
    }

    private static function row(int|string $id): ?object
    {
        $row = DB::table((new User())->getTable())->where('id', $id);
        // SQLite has no row locks: a transaction that has only read cannot go on to write once
        // another wrote, so this one takes the database's write lock with its first statement.
        if (DB::connection()->getDriverName() === 'sqlite') {
            (clone $row)->update(['id' => $id]);
        }

        return $row->lockForUpdate()->first(['password', 'email']);
    }

    private static function changing(User $user): bool
    {
        return $user->isDirty('password')
            || self::address($user->getAttribute('email')) !== self::address($user->getRawOriginal('email'));
    }

    /** Compared without case: an address written in another case is the same one. */
    private static function address(mixed $email): string
    {
        return mb_strtolower((string) $email);
    }

    /** Ends the account's sessions and takes back its codes, but for one this same save sets. */
    private static function withdraw(User $user): void
    {
        DB::transaction(static function () use ($user): void {
            self::lock($user->getKey());
            $codes = ['reset_password_token'];
            if (self::address($user->getAttribute('email')) !== self::address($user->getRawOriginal('email'))) {
                $codes[] = 'confirmation_token';
            }
            foreach ($codes as $code) {
                if (! $user->isDirty($code)) {
                    // On the model too, whose save would otherwise leave a stale one in memory.
                    $user->forceFill([$code => null]);
                    DB::table($user->getTable())->where('id', $user->getKey())->update([$code => null]);
                }
            }
            StrapiSessions::end($user);
        });
    }
}
