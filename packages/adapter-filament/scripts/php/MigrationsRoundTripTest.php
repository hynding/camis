<?php

declare(strict_types=1);

namespace Tests\Feature;

use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Every migration of the app, the generated ones and those the scaffold publishes, undoes what it did
 * and no more: rolled back one by one, the tables are after each `down` what they were before its
 * `up`; rolled back at once, none is left; and migrated again, they are what they were at first. How
 * a column with an index, a key or rows of another type goes is each database's own.
 */
final class MigrationsRoundTripTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Schema::dropAllTables();
        Artisan::call('migrate:install');
    }

    protected function tearDown(): void
    {
        Schema::dropAllTables();
        parent::tearDown();
    }

    public function test_each_rollback_leaves_what_the_migration_found(): void
    {
        $found = [];
        foreach ($this->migrations() as $migration) {
            $found[$migration] = $this->tables();
            $this->runs('migrate', ['--path' => "database/migrations/{$migration}.php"]);
        }
        $migrated = $this->tables();
        foreach (array_reverse($found) as $migration => $tables) {
            $this->runs('migrate:rollback', ['--step' => 1], $migration);
            $this->assertSame($tables, $this->tables(), "{$migration} does not undo what it did");
        }

        $this->runs('migrate');
        $this->assertSame($migrated, $this->tables(), 'migrated again');
    }

    public function test_all_roll_back_at_once_and_migrate_again(): void
    {
        $this->runs('migrate');
        $migrated = $this->tables();
        $this->runs('migrate:rollback');
        $this->assertSame([], $this->tables());
        $this->runs('migrate');
        $this->assertSame($migrated, $this->tables());
    }

    /** @return list<string> */
    private function migrations(): array
    {
        $migrations = array_map(fn (string $file): string => basename($file, '.php'), glob(database_path('migrations/*.php')) ?: []);
        sort($migrations);
        $this->assertNotSame([], $migrations);

        return $migrations;
    }

    /** @param array<string, mixed> $options */
    private function runs(string $command, array $options = [], string $named = ''): void
    {
        $exit = Artisan::call($command, [...$options, '--force' => true]);
        $output = Artisan::output();
        $this->assertSame(0, $exit, $output);
        $this->assertStringContainsString($named, $output);
    }

    /** @return array<string, mixed> each table with its columns, indexes and foreign keys */
    private function tables(): array
    {
        $mysql = in_array(Schema::getConnection()->getDriverName(), ['mysql', 'mariadb'], true);
        $tables = [];
        foreach (Schema::getTables(Schema::getCurrentSchemaName()) as ['name' => $table]) {
            if ($table === 'migrations') {
                continue;
            }
            // MySQL makes an index for a foreign key without one, and keeps it when the key goes: the key is what is compared.
            $indexes = array_filter(Schema::getIndexes($table), fn (array $index): bool => ! $mysql || $index['unique'] || ! str_ends_with($index['name'], '_foreign'));
            $byName = fn (array $parts): array => collect($parts)->sortBy(fn (array $part): string => json_encode($part))->values()->all();
            $tables[$table] = [
                'columns' => Schema::getColumns($table),
                'indexes' => $byName($indexes),
                'foreign keys' => $byName(Schema::getForeignKeys($table)),
            ];
        }
        ksort($tables);

        return $tables;
    }
}
