<?php

declare(strict_types=1);

namespace Tests\Feature;

use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use RuntimeException;
use Tests\TestCase;

/** What the rollback of a migration does with rows that only fit the schema it made. */
final class MigrationsRollbackRowsTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Schema::dropAllTables();
        Artisan::call('migrate', ['--force' => true]);
    }

    protected function tearDown(): void
    {
        Schema::dropAllTables();
        parent::tearDown();
    }

    public function test_an_account_without_a_password_is_refused_before_anything_changes(): void
    {
        $account = fn (string $name, ?string $password): array => ['name' => $name, 'username' => $name, 'email' => "{$name}@example.test", 'password' => $password];
        DB::table('users')->insert([$account('ann', 'hash'), $account('bob', null)]);
        $tables = Schema::getTableListing();
        $down = fn () => (require database_path('migrations/0001_01_02_000004_allow_users_without_password.php'))->down();

        try {
            $down();
            $this->fail('an account without a password was given a column that has to have one');
        } catch (RuntimeException $refused) {
            $this->assertSame('Accounts without a password in the table users: 1, as a sign-in provider makes them. Undone, this migration makes the password required again, so it has changed nothing. The migrations after it that the same rollback undid stay undone: php artisan migrate makes their tables again, empty. To go on with the rollback, set a password for each account or delete it, and run the same command again.', $refused->getMessage());
        }
        $this->assertSame($tables, Schema::getTableListing());
        $this->assertSame(2, DB::table('users')->count());

        DB::table('users')->whereNull('password')->update(['password' => 'hash']);
        $down();
        $this->assertSame(['ann', 'bob'], DB::table('users')->orderBy('name')->pluck('name')->all());
        $this->assertFalse(collect(Schema::getColumns('users'))->firstWhere('name', 'password')['nullable']);
    }

    /** Without its kind it would pass for a read-only token of the content API, also once migrated again. */
    public function test_an_admin_token_goes_with_the_columns_that_tell_it_apart(): void
    {
        $token = fn (string $kind): array => ['name' => $kind, 'access_key' => $kind, 'kind' => $kind];
        DB::table('strapi_api_tokens')->insert([$token('content-api'), $token('admin')]);
        $migration = require database_path('migrations/0001_01_02_000008_add_admin_tokens_to_strapi_api_tokens_table.php');
        $migration->down();
        $migration->up();
        $this->assertSame(['content-api'], DB::table('strapi_api_tokens')->pluck('name')->all());
    }

    /** SQLite and MySQL keep what a rollback did before it was cut off: run again, it does the rest. */
    public function test_a_rollback_cut_off_half_way_is_finished_by_the_next(): void
    {
        $username = require database_path('migrations/0001_01_02_000000_add_username_to_users_table.php');
        Schema::table('users', fn (Blueprint $table) => $table->dropUnique(['username']));
        $username->down();
        $username->down();
        $this->assertFalse(Schema::hasColumn('users', 'username'));

        $admin = require database_path('migrations/0001_01_02_000008_add_admin_tokens_to_strapi_api_tokens_table.php');
        $cuts = [
            'the key gone' => fn (Blueprint $table) => $table->dropForeign(['admin_user_owner_id']),
            'the owner gone' => fn (Blueprint $table) => $table->dropConstrainedForeignId('admin_user_owner_id'),
            'the kind gone too' => function (Blueprint $table): void {
                $table->dropConstrainedForeignId('admin_user_owner_id');
                $table->dropColumn('kind');
            },
        ];
        foreach ($cuts as $cut => $undo) {
            Schema::table('strapi_api_tokens', $undo);
            $admin->down();
            $this->assertSame([], array_intersect(['kind', 'admin_user_owner_id', 'admin_permissions'], Schema::getColumnListing('strapi_api_tokens')), $cut);
            $admin->up();
        }
    }
}
