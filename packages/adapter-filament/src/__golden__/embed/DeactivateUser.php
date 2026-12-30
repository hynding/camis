<?php

declare(strict_types=1);

namespace App\Filament\CamisPanel\Actions;

use App\Filament\CamisPanel\Contracts\AdminAction;
use Illuminate\Contracts\Auth\Authenticatable;
use Illuminate\Database\Eloquent\Model;

// Ring 2 action — hand-written. camis seeds this once and never overwrites it.
final class DeactivateUser implements AdminAction
{
    public function handle(Model $record, array $input, Authenticatable $user): ?string
    {
        // TODO: implement "Deactivate" on a User.
        return null;
    }
}
