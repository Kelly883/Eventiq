<?php

namespace Tests\Concerns;

use Illuminate\Support\Facades\DB;

/**
 * Hand-built-schema migration tests: each test creates the OLD
 * schema by hand and runs a migration's up() directly, so it needs
 * an empty database. On the SQLite job the default connection is
 * already a fresh in-memory database; on the Postgres job the
 * default connection is the migrated eventiq_test database, where
 * Schema::create('users', ...) collides with the real schema
 * (SQLSTATE 42P07). Point the default connection at a dedicated
 * in-memory SQLite connection for the duration of each test so
 * the same assertions run in both jobs instead of being skipped
 * on Postgres.
 */
trait UsesInMemorySqliteConnection
{
    private ?string $previousDefaultConnection = null;

    protected function setUpUsesInMemorySqliteConnection(): void
    {
        $this->previousDefaultConnection = DB::getDefaultConnection();
        if (DB::connection()->getDriverName() === 'sqlite') {
            return;
        }
        config(['database.connections.sqlite_migration_test' => [
            'driver' => 'sqlite',
            'database' => ':memory:',
            'prefix' => '',
            'foreign_key_constraints' => true,
        ]]);
        DB::purge('sqlite_migration_test');
        DB::setDefaultConnection('sqlite_migration_test');
    }

    // No teardown: the application (and its database config) is
    // recreated for every test, restoring the job's default.
}
