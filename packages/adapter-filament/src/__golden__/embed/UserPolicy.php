<?php

declare(strict_types=1);

namespace App\Policies;

use App\Models\User;
use App\Filament\CamisPanel\PanelRole;
use App\Filament\CamisPanel\PanelValue;
use App\Support\Ring1;

class UserPolicy
{
    public function create(User $user): bool
    {
        return false;
    }

    public function deleteAny(User $user): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function delete(User $user, User $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function viewAny(User $user): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function view(User $user, User $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function updateAny(User $user): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function update(User $user, User $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function deactivateAction(User $user, User $record): bool
    {
        if (! in_array(PanelRole::of($user), ['admin'], true)) {
            return false;
        }
        $data = [
            'user.id' => $user->id,
            'user.email' => $user->email,
            'user.role' => PanelRole::of($user),
            'record.name' => $record->name,
            'record.email' => $record->email,
            'record.role' => PanelValue::of($record->role),
            'record.id' => $record->getKey(),
        ];
        $result = Ring1::and(fn() => Ring1::ne(fn() => Ring1::var($data, 'record.id'), fn() => Ring1::var($data, 'user.id')), fn() => Ring1::ne(fn() => Ring1::var($data, 'record.role'), fn() => Ring1::lit('admin')));
        return $result['ok'] === true && $result['value'] === true;
    }

    public function deleteAccountAction(User $user, User $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function changeRoleAction(User $user, User $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function resendVerificationAction(User $user, User $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function moveSchoolAction(User $user, User $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }
}
