<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Boot-time migrations with bounded lock/statement waits.
 *
 * The bounds are applied with SET after connecting, never via
 * PGOPTIONS/libpq startup parameters: Neon's pooler rejects
 * unsupported startup parameters (lock_timeout) and the connection
 * fails before migrate can even check the repository table.
 */
class MigrateBounded extends Command
{
    protected $signature = 'migrate:bounded';

    protected $description = 'Run migrations with post-connect lock/statement timeouts (pooler-safe)';

    public function handle(): int
    {
        if (DB::connection()->getDriverName() === 'pgsql') {
            DB::statement("SET lock_timeout = '15s'");
            DB::statement("SET statement_timeout = '300s'");
        }

        return $this->call('migrate', [
            '--force' => true,
            '--no-interaction' => true,
        ]);
    }
}
