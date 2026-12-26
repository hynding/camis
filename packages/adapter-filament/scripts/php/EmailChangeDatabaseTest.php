<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Database\Events\TransactionRolledBack;
use Illuminate\Database\QueryException;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Foundation\Testing\RefreshDatabaseState;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * What a change of address (the email-change fixture) needs a database without a transaction around
 * the test for (issue #167): a table of the same name another migration left, and a confirmation the
 * database undoes for another's work. CI's email-change job copies this into the scaffolded app's
 * tests/Feature, once per database.
 */
class EmailChangeDatabaseTest extends TestCase
{
    private const TABLE = 'email_changes';

    private const REPLACED = '9999_12_31_000002_replace_earlier_email_changes_table';

    private const PASSWORD = 'secret1';

    private string $code;

    protected function setUp(): void
    {
        parent::setUp();
        $this->artisan('migrate:fresh')->assertExitCode(0);
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
        config(['camis-email-change.url' => 'https://site.camis.test/confirm']);
        foreach (['RequestEmailChange', 'ConfirmEmailChange'] as $endpoint) {
            config(["camis-endpoints.{$endpoint}.throttle_per_minute" => 1000]);
        }
        $this->code = str_repeat('a', 43);
    }

    protected function tearDown(): void
    {
        // What was written stays, so whichever test comes next is to migrate again.
        RefreshDatabaseState::$migrated = false;
        parent::tearDown();
    }

    // ------------------------------------------------------------------- a table made before it

    private static function columns(Blueprint $table): void
    {
        $table->id();
        $table->string('document_id', 24)->unique();
        $table->string('new_email', 254);
        $table->string('token_hash', 64)->unique();
        $table->dateTime('expires_at', 3);
        $table->foreignId('created_by_id')->nullable()->constrained('admin_users')->nullOnDelete();
        $table->foreignId('updated_by_id')->nullable()->constrained('admin_users')->nullOnDelete();
        $table->timestamps(3);
    }

    /** @return iterable<string, array{\Closure(Blueprint): void, bool}> */
    public static function earlierTables(): iterable
    {
        $shapes = [
            // Nothing tells it from the flow's, nor whether its own flow had ended the link.
            'the very shape of the flow\'s' => [static function (Blueprint $table): void {
                self::columns($table);
                $table->foreignId('owner_id')->constrained('users')->cascadeOnDelete();
            }],
            'the same columns, and no cascade' => [static function (Blueprint $table): void {
                self::columns($table);
                $table->foreignId('owner_id')->constrained('users');
            }],
            'the same columns, and no key' => [static function (Blueprint $table): void {
                self::columns($table);
                $table->unsignedBigInteger('owner_id');
            }],
            'an owner that may be missing' => [static function (Blueprint $table): void {
                self::columns($table);
                $table->foreignId('owner_id')->nullable()->constrained('users')->cascadeOnDelete();
            }],
        ];
        yield from self::byEitherName($shapes);
    }

    /**
     * Tables that hold something else, with a row and the difference a refusal names.
     *
     * @return iterable<string, array{\Closure(Blueprint): void, array<string, mixed>, string, bool, string}>
     */
    public static function otherTables(): iterable
    {
        $tables = self::byEitherName([
            // A type of the project's own: a password changed since is told by the stamp alone.
            "a waiting change of another flow's" => [static function (Blueprint $table): void {
                self::columns($table);
                $table->string('password_stamp', 64);
                $table->foreignId('owner_id')->constrained('users');
            }, ['document_id' => 'a', 'owner_id' => 1, 'new_email' => 'ada.new@camis.test', 'token_hash' => 'a', 'expires_at' => '2030-01-02 03:04:05', 'password_stamp' => 'a'],
                'it has password_stamp, which the flow does not'],
            'an audit of the addresses accounts had' => [static function (Blueprint $table): void {
                $table->id();
                $table->unsignedBigInteger('user_id');
                $table->string('old_email');
                $table->string('new_email');
                $table->timestamp('created_at')->nullable();
            }, ['user_id' => 1, 'old_email' => 'ada@camis.test', 'new_email' => 'ada.new@camis.test'],
                'it has old_email, user_id, which the flow does not, and lacks created_by_id, document_id, expires_at, owner_id, token_hash, updated_at, updated_by_id'],
            'fewer columns' => [static function (Blueprint $table): void {
                $table->id();
                $table->string('new_email');
            }, ['new_email' => 'ada.new@camis.test'],
                'it lacks created_at, created_by_id, document_id, expires_at, owner_id, token_hash, updated_at, updated_by_id'],
        ]);
        foreach ($tables as $name => $table) {
            foreach (['migrate', 'camis:schema-sync'] as $command) {
                yield "{$name}, on {$command}" => [...$table, $command];
            }
        }
    }

    /** @param array<string, list<mixed>> $tables */
    private static function byEitherName(array $tables): iterable
    {
        foreach ($tables as $name => $table) {
            yield "{$name}, by a migration of the same name" => [...$table, true];
            yield "{$name}, by one of another name" => [...$table, false];
        }
    }

    /** The database as the project left it before it asked for the flow. */
    private function madeBefore(\Closure $make, bool $sameName): void
    {
        Schema::drop(self::TABLE);
        Schema::create(self::TABLE, $make);
        $created = DB::table('migrations')->where('migration', 'like', '%_create_email_changes_table');
        self::assertSame(1, $created->count());
        if (! $sameName) {
            $created->delete();
        }
        DB::table('migrations')->where('migration', self::REPLACED)->delete();
    }

    private function waits(): void
    {
        $this->postJson('/api/auth/local/register', ['username' => 'ada', 'email' => 'ada@camis.test', 'password' => self::PASSWORD])->assertOk();
        $user = User::query()->sole();
        DB::table(self::TABLE)->insert(['document_id' => 'a', 'owner_id' => $user->id, 'new_email' => 'ada.new@camis.test', 'token_hash' => hash('sha256', $this->code), 'expires_at' => now()->addMinutes(20)]);
    }

    private function confirm(string $code): TestResponse
    {
        return $this->postJson('/api/account/email-change/confirm', ['token' => $code]);
    }

    /** The flow on the table as it is now: an ask, its link, and an account deleted while it waits. */
    private function assertServed(): void
    {
        $jwt = (string) $this->postJson('/api/auth/local', ['identifier' => 'ada@camis.test', 'password' => self::PASSWORD])->assertOk()->json('jwt');
        $this->withToken($jwt)->postJson('/api/account/email-change', ['email' => 'ada.new@camis.test', 'password' => self::PASSWORD])->assertOk();
        $this->flushHeaders();
        $link = Mail::getSymfonyTransport()->messages()->map(fn ($sent): string => (string) $sent->getOriginalMessage()->getTextBody())->first(fn (string $text): bool => str_contains($text, '?code='));
        self::assertSame(1, preg_match('/\?code=([A-Za-z0-9_-]{43})/', (string) $link, $match));
        $this->confirm($match[1])->assertOk();
        $user = User::query()->where('email', 'ada.new@camis.test')->sole();
        DB::table(self::TABLE)->insert(['document_id' => 'b', 'owner_id' => $user->id, 'new_email' => 'b@camis.test', 'token_hash' => 'b', 'expires_at' => now()->addMinutes(20)]);
        $user->delete();
        self::assertSame(0, DB::table(self::TABLE)->count());
    }

    #[DataProvider('earlierTables')]
    public function test_a_table_made_before_the_flow_is_replaced_with_what_waited_in_it(\Closure $make, bool $sameName): void
    {
        $this->madeBefore($make, $sameName);
        $this->waits();

        $this->artisan('migrate', ['--force' => true])->assertExitCode(0);

        self::assertSame(0, DB::table(self::TABLE)->count());
        $this->confirm($this->code)->assertStatus(400);
        self::assertSame('ada@camis.test', User::query()->sole()->email);
        $this->assertServed();
        $this->artisan('migrate', ['--force' => true])->expectsOutputToContain('Nothing to migrate')->assertExitCode(0);
    }

    /** The Content-Type Builder's sync, which compares what the migrations declare and keeps rows. */
    #[DataProvider('earlierTables')]
    public function test_the_schema_sync_replaces_it_too(\Closure $make, bool $sameName): void
    {
        $this->madeBefore($make, $sameName);
        $this->waits();

        $this->artisan('camis:schema-sync', ['--force' => true])->assertExitCode(0);

        self::assertSame(0, DB::table(self::TABLE)->count());
        $this->assertServed();
    }

    /** A table that holds something else is no one's to drop: refused as it is, until it is emptied. */
    #[DataProvider('otherTables')]
    public function test_a_table_that_holds_something_else_is_refused_until_it_is_empty(\Closure $make, array $row, string $differs, bool $sameName, string $command): void
    {
        $this->postJson('/api/auth/local/register', ['username' => 'ada', 'email' => 'ada@camis.test', 'password' => self::PASSWORD])->assertOk();
        if (isset($row['owner_id'])) {
            $row['owner_id'] = User::query()->sole()->id;
        }
        $this->madeBefore($make, $sameName);
        DB::table(self::TABLE)->insert($row);
        $columns = Schema::getColumns(self::TABLE);
        $held = DB::table(self::TABLE)->get()->all();

        // Twice: a refused run changes nothing, for the next one either.
        for ($i = 0; $i < 2; $i++) {
            $said = null;
            try {
                $this->artisan($command, ['--force' => true])->run();
            } catch (\RuntimeException $refused) {
                $said = $refused->getMessage();
            }
            self::assertStringContainsString('The table email_changes is not of accounts.emailChange, and holds rows: 1', (string) $said);
            self::assertStringContainsString("{$differs}.", $said);
            self::assertStringContainsString('DELETE FROM email_changes;', $said);
            self::assertEquals($held, DB::table(self::TABLE)->get()->all());
            self::assertEquals($columns, Schema::getColumns(self::TABLE));
        }

        DB::table(self::TABLE)->delete();
        $this->artisan($command, ['--force' => true])->assertExitCode(0);
        $this->assertServed();
    }

    /** One a database without transactions for its schema was cut off at, once the earlier was gone. */
    public function test_a_table_that_is_not_there_is_made(): void
    {
        Schema::drop(self::TABLE);
        DB::table('migrations')->where('migration', self::REPLACED)->delete();

        $this->artisan('migrate', ['--force' => true])->assertExitCode(0);

        self::assertTrue(Schema::hasTable(self::TABLE));
    }

    /** @return array<string, array{string}> */
    public static function upgrades(): array
    {
        return ['migrate' => ['migrate'], 'the schema sync' => ['camis:schema-sync']];
    }

    /** It is replaced once: a later deployment keeps the links the flow has mailed since. */
    #[DataProvider('upgrades')]
    public function test_the_table_is_left_as_it_is_from_then_on(string $command): void
    {
        $this->waits();

        $this->artisan($command, ['--force' => true])->assertExitCode(0);

        self::assertSame(1, DB::table('migrations')->where('migration', self::REPLACED)->count());
        $this->confirm($this->code)->assertOk();
    }

    // -------------------------------------------------------------- undone for another's work

    private static function deadlock(): QueryException
    {
        return new QueryException('camis', 'update', [], new class ('SQLSTATE[40001]: Serialization failure: 1213 Deadlock found when trying to get lock; try restarting transaction') extends \PDOException {
            protected $code = '40001';
        });
    }

    /** Refuses the account's write for a deadlock so many times. */
    private static function refuseWrites(int $times): \Closure
    {
        $refused = 0;
        User::updating(function () use (&$refused, $times): void {
            if ($refused < $times) {
                $refused++;
                throw self::deadlock();
            }
        });

        return function () use (&$refused): int {
            return $refused;
        };
    }

    public function test_a_confirmation_undone_for_a_deadlock_is_begun_again(): void
    {
        $this->waits();
        $refused = self::refuseWrites(7);

        $this->confirm($this->code)->assertOk()->assertExactJson(['data' => ['email' => 'ada.new@camis.test']]);

        self::assertSame(7, $refused());
        self::assertSame(0, DB::table(self::TABLE)->count());
    }

    public function test_one_undone_each_time_answers_503_and_its_link_stays_good(): void
    {
        $this->waits();
        $refused = self::refuseWrites(8);

        $this->confirm($this->code)->assertStatus(503)->assertJsonPath('error.name', 'ServiceUnavailableError');

        self::assertSame(8, $refused());
        self::assertSame('ada@camis.test', User::query()->sole()->email);
        $this->confirm($this->code)->assertOk();
    }

    public function test_an_ask_undone_for_a_deadlock_is_begun_again_too(): void
    {
        $jwt = (string) $this->postJson('/api/auth/local/register', ['username' => 'ada', 'email' => 'ada@camis.test', 'password' => self::PASSWORD])->assertOk()->json('jwt');
        $refused = 0;
        DB::beforeExecuting(function (string $sql) use (&$refused): void {
            if (str_starts_with($sql, 'insert') && str_contains($sql, 'email_changes') && $refused < 15) {
                $refused++;
                throw self::deadlock();
            }
        });
        $ask = fn (): TestResponse => $this->withToken($jwt)->postJson('/api/account/email-change', ['email' => 'ada.new@camis.test', 'password' => self::PASSWORD]);

        $ask()->assertStatus(503)->assertJsonPath('error.name', 'ServiceUnavailableError');
        self::assertCount(0, Mail::getSymfonyTransport()->messages());
        $ask()->assertOk();

        self::assertSame(15, $refused);
        self::assertSame(1, DB::table(self::TABLE)->count());
        self::assertCount(2, Mail::getSymfonyTransport()->messages());
    }

    /** Another process that holds the change, then wants the account the confirmation holds. */
    public function test_a_confirmation_the_database_ends_for_a_deadlock_succeeds(): void
    {
        if (DB::getDriverName() === 'sqlite') {
            self::markTestSkipped('SQLite runs one write at a time.');
        }
        $this->waits();
        $undone = 0;
        Event::listen(TransactionRolledBack::class, function () use (&$undone): void {
            $undone++;
        });
        $other = $this->holdElsewhere();

        $this->confirm($this->code)->assertOk();

        $said = stream_get_contents($other[1]);
        proc_close($other[0]);
        self::assertSame("done\n", $said);
        self::assertGreaterThan(0, $undone);
        self::assertSame('ada.new@camis.test', User::query()->where('username', 'ada')->sole()->email);
    }

    /**
     * Returned once it holds the change. A while later it writes the account, whose row the
     * confirmation holds by then: a cycle, which the database ends by the confirmation, since this
     * one looks for it later (PostgreSQL) or has written more (MySQL).
     *
     * @return array{resource, resource}
     */
    private function holdElsewhere(): array
    {
        $config = DB::connection()->getConfig();
        $driver = DB::getDriverName() === 'pgsql' ? 'pgsql' : 'mysql';
        $other = proc_open([PHP_BINARY, '-r', <<<'PHP'
            [, $driver, $dsn, $user, $password] = $argv;
            $db = new PDO("{$driver}:{$dsn}", $user, $password, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
            if ($driver === 'pgsql') {
                $db->exec("SET deadlock_timeout = '20s'");
            }
            $db->beginTransaction();
            $db->exec("UPDATE email_changes SET created_at = NULL");
            for ($i = 0; $i < 300; $i++) {
                $db->exec("INSERT INTO password_reset_tokens (email, token) VALUES ('filler{$i}', 'x')");
            }
            echo "held\n";
            usleep(700_000);
            $db->exec("UPDATE users SET updated_at = NULL WHERE username = 'ada'");
            $db->commit();
            echo "done\n";
            PHP, '--', $driver, "host={$config['host']};port={$config['port']};dbname={$config['database']}", (string) $config['username'], (string) $config['password']], [1 => ['pipe', 'w']], $pipes);
        self::assertIsResource($other);
        self::assertSame("held\n", fgets($pipes[1]));

        return [$other, $pipes[1]];
    }
}
