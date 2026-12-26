<?php

declare(strict_types=1);

namespace Tests\Feature;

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
            $this->assertSame('Accounts without a password in the table users: 1, as a sign-in provider makes them. Undone, this migration makes the password required again; it has changed nothing yet. Set a password for each or delete it, and run the same command again.', $refused->getMessage());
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
}
