<?php

declare(strict_types=1);

// Helpers for camis's panel tests — hand-written. camis seeds this once and never overwrites it:
// make them build the users and records this app's own rules expect.

use App\Models\User;
use Illuminate\Database\Eloquent\Model;

if (! function_exists('camisPanelUser')) {
    /** A user holding $role who passes every check the panel's middleware makes but the role's. */
    function camisPanelUser(string $role): User
    {
        return User::factory()->create(['role' => $role]);
    }
}

if (! function_exists('camisPanelRefusedAdmins')) {
    /**
     * Admins this app's middleware turns away (unverified, deactivated), each made by a closure.
     *
     * @return array<string, Closure(): User>
     */
    function camisPanelRefusedAdmins(): array
    {
        return [];
    }
}

if (! function_exists('camisPanelRecord')) {
    /**
     * An entry of $model for an action to be refused on.
     *
     * @param  class-string<Model>  $model
     */
    function camisPanelRecord(string $model): Model
    {
        return $model::factory()->create();
    }
}
