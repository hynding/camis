<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// An account made through a sign-in provider has no password, as in Strapi.
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table): void {
            $table->string('password')->nullable()->change();
        });
    }

    public function down(): void
    {
        // Before the change: SQLite, refusing a row half way, would leave the copy it makes of the table
        // behind, and every later try would fail on that.
        $without = DB::table('users')->whereNull('password')->count();
        if ($without > 0) {
            throw new RuntimeException("Accounts without a password in the table users: {$without}, as a sign-in provider makes them. Undone, this migration makes the password required again, so it has changed nothing. The migrations after it that the same rollback undid stay undone: php artisan migrate makes their tables again, empty. To go on with the rollback, set a password for each account or delete it, and run the same command again.");
        }
        Schema::table('users', function (Blueprint $table): void {
            $table->string('password')->nullable(false)->change();
        });
    }
};
