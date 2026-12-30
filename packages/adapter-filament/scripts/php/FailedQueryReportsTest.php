<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Contracts\Debug\ExceptionHandler;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * A failed query is reported without its values (issue #159): not those Laravel writes into the
 * statement, nor those the database quotes back, in the log or to another reporter. CI copies this
 * into the scaffolded app's tests/Feature, once per database.
 */
class FailedQueryReportsTest extends TestCase
{
    use RefreshDatabase;

    private const SECRET = 'ada.lovelace@example.test';

    private string $log;

    protected function setUp(): void
    {
        parent::setUp();
        $this->log = sys_get_temp_dir().'/camis-reports-'.bin2hex(random_bytes(4)).'.log';
        config(['logging.channels.probe' => ['driver' => 'single', 'path' => $this->log], 'logging.default' => 'probe']);
        Log::setDefaultDriver('probe');
    }

    protected function tearDown(): void
    {
        @unlink($this->log);
        parent::tearDown();
    }

    private static function failing(\Closure $query): \Throwable
    {
        try {
            // Its own savepoint, so PostgreSQL's aborted statement leaves the test's transaction.
            DB::transaction($query);
        } catch (\Throwable $error) {
            return $error;
        }
        self::fail('the query did not fail');
    }

    private static function duplicate(): \Throwable
    {
        User::factory()->create(['email' => self::SECRET]);

        return self::failing(fn () => DB::table('users')->insert(['name' => 'Ada', 'email' => self::SECRET, 'password' => 'a stored hash']));
    }

    private function logged(): string
    {
        return is_file($this->log) ? (string) file_get_contents($this->log) : '';
    }

    public function test_the_log_has_the_statement_and_the_codes_but_no_value(): void
    {
        $error = self::duplicate();
        self::assertStringContainsString(self::SECRET, $error->getMessage());

        report($error);

        $log = $this->logged();
        self::assertStringContainsString('insert into', $log);
        self::assertStringContainsString('SQLSTATE[23', $log);
        self::assertStringContainsString('?', $log);
        self::assertStringNotContainsString(self::SECRET, $log);
        self::assertStringNotContainsString('a stored hash', $log);
    }

    public function test_another_reporter_is_given_none_either(): void
    {
        $seen = null;
        $this->app->make(ExceptionHandler::class)->reportable(function (\Throwable $error) use (&$seen): void {
            $seen = $error;
        });
        report(new \RuntimeException('Could not register: '.($duplicate = self::duplicate())->getMessage(), 0, $duplicate));

        self::assertNotNull($seen);
        self::assertStringStartsWith('Could not register: SQLSTATE[23', $seen->getMessage());
        self::assertStringNotContainsString(self::SECRET, (string) $seen);
        $query = $seen->getPrevious();
        self::assertInstanceOf(QueryException::class, $query);
        self::assertSame([], $query->getBindings());
        self::assertStringNotContainsString(self::SECRET, json_encode($query->errorInfo, JSON_THROW_ON_ERROR));
    }

    public function test_a_statement_that_may_hold_a_value_of_its_own_is_withheld(): void
    {
        report(self::failing(fn () => DB::select("select * from users where no_such_column = '".self::SECRET."'")));
        self::assertStringContainsString('withheld', $this->logged());
        self::assertStringNotContainsString(self::SECRET, $this->logged());

        // Shaped as a name, which on MySQL a string in double quotes may be as well.
        report(self::failing(fn () => DB::select('select * from no_such_table where name = "lovelace"')));
        if (in_array(DB::connection()->getDriverName(), ['mysql', 'mariadb'], true)) {
            self::assertStringNotContainsString('lovelace', $this->logged());
        }
    }

    public function test_a_number_written_into_a_statement_is_left_out_of_it(): void
    {
        report(self::failing(fn () => DB::select('select 4111111111111111, 1.5e3 from users u1 where u1.no_such_column = ? and u1.id in (77,-88)', [5])));
        self::assertStringContainsString('select ?, ? from users u1 where u1.no_such_column = ? and u1.id in (?,-?)', $this->logged());
        self::assertStringNotContainsString('4111', $this->logged());
    }

    public function test_a_database_that_cannot_be_reached_is_still_named(): void
    {
        config(['database.connections.unreachable' => ['driver' => 'mysql', 'host' => '127.0.0.1', 'port' => 7499, 'database' => 'camis', 'username' => 'camis', 'password' => 'camis', 'options' => [\PDO::ATTR_TIMEOUT => 1]]]);
        try {
            DB::connection('unreachable')->select('select 1');
        } catch (\Throwable $error) {
            report($error);
        }
        self::assertStringContainsString('Connection refused', $this->logged());
    }

    /** What the answer is decided by is as it was. */
    public function test_the_answer_is_the_same(): void
    {
        User::factory()->create(['email' => self::SECRET]);
        Route::middleware('api')->post('/api/breaks-a-constraint', static fn () => DB::transaction(static fn () => DB::table('users')->insert(['name' => 'Ada', 'email' => self::SECRET, 'password' => 'x'])));
        $answer = $this->postJson('/api/breaks-a-constraint')->assertStatus(400)->assertJsonPath('error.name', 'ValidationError');
        self::assertStringNotContainsString(self::SECRET, (string) $answer->getContent());
    }
}
