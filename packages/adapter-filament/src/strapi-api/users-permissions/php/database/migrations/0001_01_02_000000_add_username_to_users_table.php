<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table): void {
            $table->string('username')->nullable()->unique()->after('name');
        });
    }

    public function down(): void
    {
        // SQLite drops no column an index still names. Each only if there: a run cut off may have dropped it.
        if (Schema::hasIndex('users', ['username'], 'unique')) {
            Schema::table('users', fn (Blueprint $table) => $table->dropUnique(['username']));
        }
        if (Schema::hasColumn('users', 'username')) {
            Schema::table('users', fn (Blueprint $table) => $table->dropColumn('username'));
        }
    }
};
