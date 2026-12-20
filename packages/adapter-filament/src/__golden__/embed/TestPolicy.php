<?php

declare(strict_types=1);

namespace App\Policies;

use App\Models\Test;
use App\Models\User;
use App\Filament\CamisPanel\PanelRole;
use App\Support\Ring1;

class TestPolicy
{
    public function create(User $user): bool
    {
        return false;
    }

    public function deleteAny(User $user): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function delete(User $user, Test $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function viewAny(User $user): bool
    {
        return in_array(PanelRole::of($user), ['admin', 'teacher'], true);
    }

    public function view(User $user, Test $record): bool
    {
        if (! in_array(PanelRole::of($user), ['admin', 'teacher'], true)) {
            return false;
        }
        if (in_array(PanelRole::of($user), ['admin'], true)) {
            return true;
        }
        $data = [
            'user.id' => $user->id,
            'user.email' => $user->email,
            'user.role' => PanelRole::of($user),
            'record.title' => $record->title,
            'record.visibility' => $record->visibility,
            'record.authorId' => $record->author_id,
        ];
        if (in_array(PanelRole::of($user), ['teacher'], true)) {
            $result = Ring1::eq(fn() => Ring1::var($data, 'record.authorId'), fn() => Ring1::var($data, 'user.id'));
            if ($result['ok'] === true && $result['value'] === true) {
                return true;
            }
        }

        return false;
    }

    public function updateAny(User $user): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }

    public function update(User $user, Test $record): bool
    {
        return in_array(PanelRole::of($user), ['admin'], true);
    }
}
