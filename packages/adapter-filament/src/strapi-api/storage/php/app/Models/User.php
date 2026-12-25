<?php

declare(strict_types=1);

namespace App\Models;

use App\Casts\StrapiDateTime;
use App\Support\StrapiAccountStamps;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Foundation\Auth\User as Authenticatable;

class User extends Authenticatable
{
    protected $table = 'up_users';

    protected $fillable = [
        'username',
        'email',
        'password',
        'provider',
        'confirmed',
        'blocked',
        'document_id',
        'published_at',
        'locale',
    ];

    protected $hidden = [
        'password',
    ];

    protected function casts(): array
    {
        return [
            'confirmed' => 'boolean',
            'blocked' => 'boolean',
            'created_at' => StrapiDateTime::class,
            'updated_at' => StrapiDateTime::class,
            'published_at' => StrapiDateTime::class,
        ];
    }

    /** Before the write as well as after it: a save outside a transaction is seen between them. */
    protected static function booted(): void
    {
        $renew = static function (User $user): void {
            if (StrapiAccountStamps::changing($user)) {
                StrapiAccountStamps::renew($user);
            }
        };
        static::updating($renew);
        static::updated($renew);
    }

    public function roles(): BelongsToMany
    {
        return $this->belongsToMany(UpRole::class, 'up_users_role_lnk', 'user_id', 'role_id');
    }

    public function roleType(): ?string
    {
        return $this->roles->first()?->type;
    }
}
