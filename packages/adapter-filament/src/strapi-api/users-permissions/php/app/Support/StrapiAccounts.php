<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\User;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;

/**
 * Deleting an account: every row it owns (StrapiOwnedRows, the rows a grant assigned to it), its
 * sessions and tokens, then the account, in one transaction, so a key that refuses any of it leaves
 * everything as it was. The user's own DELETE /users/me and an administrator's DELETE /users/:id
 * both go through here.
 */
final class StrapiAccounts
{
    public static function delete(User $user): void
    {
        DB::transaction(function () use ($user): void {
            // Held first, so that a sign-in either finds no account or its token goes too.
            StrapiAccountCredentials::lock($user->getKey());
            foreach (StrapiOwnedRows::TYPES as $model => $columns) {
                self::deleteOwned($model, $columns, $user);
            }
            StrapiSessions::end($user);
            $user->delete();
        });
    }

    /** Whether DELETE /users/me asks for the account's current password (on unless turned off). */
    public static function requiresPassword(): bool
    {
        return (bool) config('camis.users_permissions.account_deletion.require_password', true);
    }

    /**
     * One row at a time through the model, as the content API deletes one, so its components, media
     * links and link rows go with it and its webhooks and lifecycle hooks run.
     *
     * @param  class-string<Model>  $model
     * @param  list<string>  $columns
     */
    private static function deleteOwned(string $model, array $columns, User $user): void
    {
        $model::query()
            ->where(function (Builder $query) use ($columns, $user): void {
                foreach ($columns as $column) {
                    $query->orWhere($column, $user->getKey());
                }
            })
            ->lazyById()
            ->each(fn (Model $row) => $row->delete());
    }
}
