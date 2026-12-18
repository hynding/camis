<?php

declare(strict_types=1);

namespace Tests\Feature;

use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * A database that fails answers 503 ServiceUnavailableError without details, so a client retries
 * rather than dropping what it sent; a request the database refuses as invalid (a constraint, a
 * value that does not fit) is still the client's 400. CI copies this into the scaffolded app's
 * tests/Feature (the strapi-api fixture).
 */
class DatabaseFailureTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(\Database\Seeders\RolePermissionSeeder::class);
    }

    /** A connection no server answers: port 7499 on the loopback is never listened on by the tests. */
    private function breakTheDatabase(): void
    {
        config(['database.connections.unreachable' => [
            'driver' => 'mysql', 'host' => '127.0.0.1', 'port' => 7499, 'database' => 'camis',
            'username' => 'camis', 'password' => 'camis', 'options' => [\PDO::ATTR_TIMEOUT => 1],
        ]]);
        Route::middleware('api')->get('/api/reads-a-failed-database', static function () {
            return DB::connection('unreachable')->select('select 1');
        });
    }

    public function test_a_database_that_cannot_be_reached_answers_503_without_details(): void
    {
        $this->breakTheDatabase();

        $response = $this->getJson('/api/reads-a-failed-database');

        $response->assertStatus(503)->assertExactJson(['data' => null, 'error' => [
            'status' => 503, 'name' => 'ServiceUnavailableError', 'message' => 'Service Unavailable', 'details' => [],
        ]]);
        $this->assertStringNotContainsString('7499', (string) $response->getContent());
    }

    public function test_a_constraint_the_database_holds_is_still_the_client_s_400(): void
    {
        Route::middleware('api')->post('/api/breaks-a-constraint', static function () {
            DB::table('roles')->insert(['name' => null, 'guard_name' => 'web']);
        });

        $this->postJson('/api/breaks-a-constraint')->assertStatus(400)
            ->assertJsonPath('error.name', 'ValidationError');
    }

    public function test_a_locked_database_answers_503(): void
    {
        // A database file another process holds: not a constraint, not the client's.
        Route::middleware('api')->get('/api/database-is-busy', static function () {
            $locked = new class('SQLSTATE[HY000]: General error: 5 database is locked') extends \PDOException
            {
                public function __construct(string $message)
                {
                    parent::__construct($message);
                    $this->code = 'HY000';
                    $this->errorInfo = ['HY000', 5, 'database is locked'];
                }
            };
            throw new QueryException('sqlite', 'select 1', [], $locked);
        });

        $this->getJson('/api/database-is-busy')->assertStatus(503)->assertJsonPath('error.name', 'ServiceUnavailableError');
    }

    /** A query that fails as the database answered it, with this SQLSTATE, driver code and message. */
    private static function failure(string $state, int $code, string $message): QueryException
    {
        $failed = new class($state, $code, $message) extends \PDOException
        {
            public function __construct(string $state, int $code, string $message)
            {
                parent::__construct("SQLSTATE[{$state}]: {$message}");
                $this->code = $state;
                $this->errorInfo = [$state, $code, $message];
            }
        };

        return new QueryException('camis', 'select 1', [], $failed);
    }

    /** The status each failure answers, routed through the API. @param list<array{string, int, string}> $failures @return array<string, int> */
    private function statuses(string $name, array $failures): array
    {
        $statuses = [];
        foreach ($failures as $i => [$state, $code, $message]) {
            Route::middleware('api')->get("/api/{$name}/{$i}", static function () use ($state, $code, $message) {
                throw self::failure($state, $code, $message);
            });
            $statuses["{$state} {$code} {$message}"] = $this->getJson("/api/{$name}/{$i}")->status();
        }

        return $statuses;
    }

    /**
     * Whatever a request's input can make the database refuse is the client's 400, on every
     * database: a value out of range or of the wrong kind, too long, a constraint, a statement
     * cancelled for its cost, a transaction a refused statement aborted, a trigger's refusal, and a
     * state no list names. Only the database being unreachable or the deployment unfinished is a 503.
     */
    public function test_no_input_makes_the_database_answer_503(): void
    {
        $refused = [
            ['22003', 7, 'numeric field overflow'],
            ['22P02', 7, 'invalid input syntax for type numeric'],
            ['22001', 7, 'value too long for type character varying(255)'],
            ['22007', 7, 'invalid input syntax for type timestamp'],
            ['23505', 7, 'duplicate key value violates unique constraint'],
            ['25P02', 7, 'current transaction is aborted, commands ignored until end of transaction block'],
            ['57014', 7, 'canceling statement due to statement timeout'],
            ['P0001', 7, 'raised by a trigger'],
            ['XX000', 7, 'internal error'],
            ['22003', 1264, 'Out of range value for column'],
            ['HY000', 1366, 'Incorrect decimal value'],
            ['22001', 1406, 'Data too long for column'],
            ['23000', 1062, 'Duplicate entry'],
            ['22007', 1292, 'Incorrect datetime value'],
            ['HY000', 1, 'near "x": syntax error'],
            // A table's name is only a schema left unmigrated at the start of SQLite's message.
            ['HY000', 1, 'near "no such table:": syntax error'],
            ['HY000', 19, 'CHECK constraint failed: no such column: title'],
            ['23000', 19, 'UNIQUE constraint failed'],
            // Two requests a client sends at once can deadlock or wait out a lock, so a deadlock
            // or a lock wait is the client's to send again, never a 503 (see CHANGELOG).
            ['40P01', 7, 'deadlock detected'],
            ['40001', 7, 'could not serialize access due to concurrent update'],
            ['40001', 1213, 'Deadlock found when trying to get lock; try restarting transaction'],
            ['HY000', 1205, 'Lock wait timeout exceeded; try restarting transaction'],
        ];
        $statuses = $this->statuses('refused', $refused);

        $this->assertSame(array_fill_keys(array_keys($statuses), 400), $statuses);
    }

    public function test_a_database_that_is_unreachable_or_unfinished_answers_503_on_every_database(): void
    {
        $unavailable = [
            ['08006', 7, 'connection failure'],
            ['08001', 7, 'could not connect to server'],
            ['57P01', 7, 'terminating connection due to administrator command'],
            ['57P03', 7, 'the database system is starting up'],
            ['53300', 7, 'sorry, too many clients already'],
            ['53100', 7, 'could not extend file: No space left on device'],
            ['28P01', 7, 'password authentication failed'],
            ['HY000', 2002, 'Connection refused'],
            ['HY000', 2006, 'MySQL server has gone away'],
            ['HY000', 2013, 'Lost connection to MySQL server during query'],
            ['28000', 1045, 'Access denied for user'],
            ['HY000', 14, 'unable to open database file'],
            ['HY000', 8, 'attempt to write a readonly database'],
            ['HY000', 1, 'no such table: articles'],
            ['HY000', 1, 'no such column: title'],
        ];
        $statuses = $this->statuses('unavailable', $unavailable);

        $this->assertSame(array_fill_keys(array_keys($statuses), 503), $statuses);
    }

    /**
     * A table or column the schema lacks is the deployment's fault (migrations not run), not the
     * client's: 503 on every database, as SQLite's "no such table" (HY000) already is, not a 400
     * for MySQL's 42S02/42S22 and PostgreSQL's 42P01/42703.
     */
    public function test_a_missing_table_or_column_answers_503_on_every_database(): void
    {
        foreach (['42S02', '42P01', '42S22', '42703'] as $i => $state) {
            Route::middleware('api')->get("/api/schema-behind/{$i}", static function () use ($state) {
                $missing = new class($state) extends \PDOException
                {
                    public function __construct(string $state)
                    {
                        parent::__construct("SQLSTATE[{$state}]: the schema is behind");
                        $this->code = $state;
                        $this->errorInfo = [$state, 1146, 'the schema is behind'];
                    }
                };
                throw new QueryException('mysql', 'select * from missing', [], $missing);
            });
            $this->getJson("/api/schema-behind/{$i}")->assertStatus(503)->assertJsonPath('error.name', 'ServiceUnavailableError');
        }
        // On the database the tests run on, a table that is gone.
        Route::middleware('api')->get('/api/reads-a-dropped-table', static fn () => DB::table('camis_never_made')->get());
        $this->getJson('/api/reads-a-dropped-table')->assertStatus(503);
    }
}
