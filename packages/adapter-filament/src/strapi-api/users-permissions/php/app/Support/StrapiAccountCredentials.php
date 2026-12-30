<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;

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
        CamisAccountRow::transaction(static fn () => $user->forceFill($values)->save());
    }

    /** Locks the account's row until the transaction ends. False when there is none. */
    public static function lock(int|string $id): bool
    {
        return CamisAccountRow::lock($id) !== null;
    }

    /** Locks the account's row, and tells whether it still holds the password and address $user was read with. */
    public static function held(User $user): bool
    {
        $row = CamisAccountRow::lock($user->getKey());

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
        return CamisAccountRow::transaction(static fn (): mixed => self::held($user) ? $work() : false);
    }

    /**
     * Runs $work, a write of $account that $request asks for, holding its row. Refused as a request
     * with no session when $account is the caller's own and the session the request came with has
     * ended: whoever ended it (a change of the password) keeps the account.
     */
    public static function writing(Request $request, User $account, \Closure $work): mixed
    {
        return CamisAccountRow::transaction(static function () use ($request, $account, $work): mixed {
            self::lock($account->getKey());
            $caller = $request->user();
            if ($caller instanceof User && $caller->is($account) && self::ended($caller)) {
                throw new AuthenticationException();
            }

            return $work();
        });
    }

    /** Whether the session $caller was read with is over, its row held. */
    private static function ended(User $caller): bool
    {
        $token = $caller->currentAccessToken();
        if (! is_a($token, Sanctum::$personalAccessTokenModel)) {
            // A session of the web guard: over once the credentials are others.
            return ! self::held($caller);
        }

        // Locked, so MySQL reads the latest rows rather than the transaction's snapshot.
        return ! $token->newQuery()->whereKey($token->getKey())->lockForUpdate()->exists();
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
        CamisAccountRow::transaction(static function () use ($user): void {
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
