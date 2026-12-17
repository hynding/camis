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

    public function test_a_query_failure_of_any_other_kind_answers_503(): void
    {
        // A database that is locked, out of space or shutting down: not a constraint, not the client's.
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
