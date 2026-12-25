<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use App\Support\StrapiAccountCredentials;
use App\Support\StrapiError;
use App\Support\StrapiSessions;
use App\Support\StrapiUsers;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabaseState;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * No sign-in outlives a change of the account's credentials on a database whose transactions keep
 * to the snapshot they began with (issue #159), as PostgreSQL's do where its default isolation is
 * repeatable read. Each test runs in transactions of its own, some on two connections. CI copies
 * this into the scaffolded app's tests/Feature, once per database.
 */
class AccountIsolationTest extends TestCase
{
    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        $this->artisan('migrate:fresh')->assertExitCode(0);
        StrapiUsers::add(['username' => 'ada', 'email' => 'ada@example.test', 'password' => Hash::make('secret1'), 'confirmed' => true]);
        $this->user = User::query()->sole();
    }

    protected function tearDown(): void
    {
        // What was written stays, so whichever test comes next is to migrate again.
        RefreshDatabaseState::$migrated = false;
        parent::tearDown();
    }

    private static function onPostgres(): bool
    {
        return DB::connection()->getDriverName() === 'pgsql';
    }

    public function test_what_rests_on_a_credential_reads_what_is_committed(): void
    {
        if (! self::onPostgres()) {
            self::markTestSkipped('the other databases lock and read the latest row at any level');
        }
        DB::statement('SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        self::assertSame('repeatable read', DB::selectOne('SHOW transaction_isolation')->transaction_isolation);
        $level = fn (): string => DB::selectOne('SHOW transaction_isolation')->transaction_isolation;

        self::assertSame('read committed', StrapiAccountCredentials::whileHeld($this->user, $level));
        self::assertSame('repeatable read', $level());
    }

    /** A project's own transaction that changes the password, begun before a sign-in it did not see. */
    public function test_a_change_that_cannot_see_a_sign_in_does_not_commit(): void
    {
        if (DB::connection()->getDriverName() === 'sqlite') {
            self::markTestSkipped('a database in memory has one connection');
        }
        $default = DB::getDefaultConnection();
        config(['database.connections.another' => config("database.connections.{$default}")]);
        $changed = true;
        try {
            DB::beginTransaction();
            if (self::onPostgres()) {
                DB::statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
            }
            DB::table('users')->count();
            DB::setDefaultConnection('another');
            StrapiSessions::reissue(User::query()->sole());
            DB::setDefaultConnection($default);
            $this->user->forceFill(['password' => Hash::make('secret2')])->save();
            DB::commit();
        } catch (\PDOException $refused) {
            DB::rollBack();
            $changed = false;
            self::assertStringContainsString('SQLSTATE[40001]', $refused->getMessage());
        } finally {
            DB::setDefaultConnection($default);
            DB::purge('another');
        }
        self::assertSame($changed ? 0 : 1, $this->user->tokens()->count());
        self::assertSame($changed, Hash::check('secret2', (string) $this->user->fresh()->password));
        self::assertSame(! self::onPostgres(), $changed);
    }

    /** What a database refuses for another at work on the same rows is answered, not a 500. */
    public function test_a_refusal_for_another_change_at_the_same_time_asks_to_try_again(): void
    {
        $refused = static fn () => throw new QueryException('camis', 'update', [], new class ('SQLSTATE[40001]: Serialization failure: could not serialize access') extends \PDOException {
            protected $code = '40001';
        });
        try {
            StrapiAccountCredentials::whileHeld($this->user, $refused);
            self::fail('it was not refused');
        } catch (StrapiError $error) {
            self::assertSame([400, 'The account was changed at the same time: try again'], [$error->status, $error->getMessage()]);
        }
        // Inside a transaction of the project's own it is that transaction's, which is over.
        $this->expectException(\PDOException::class);
        DB::transaction(fn () => StrapiAccountCredentials::whileHeld($this->user, $refused));
    }
}
