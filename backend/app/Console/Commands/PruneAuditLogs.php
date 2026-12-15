<?php

namespace App\Console\Commands;

use App\Models\AuditLog;
use Illuminate\Console\Command;

class PruneAuditLogs extends Command
{
    protected $signature = 'audit:prune {--days= : Override AUDIT_LOG_RETENTION_DAYS for this run} {--dry-run : Report how many rows would be deleted without deleting} {--chunk=1000 : Delete at most this many rows per batch}';

    protected $description = 'Delete audit log database rows past their retention date.';

    public function handle(): int
    {
        $days = (int) ($this->option('days') ?? config('audit.retention_days', 365));
        $chunk = (int) $this->option('chunk');
        $dryRun = (bool) $this->option('dry-run');

        if ($days < 1) {
            $this->error('Audit retention must be at least 1 day.');

            return self::FAILURE;
        }

        if ($chunk < 1) {
            $this->error('Chunk size must be at least 1.');

            return self::FAILURE;
        }

        $cutoff = now()->subDays($days);

        $baseQuery = fn () => AuditLog::withTrashed()
            ->where(function ($query) use ($cutoff) {
                $query->where('retention_date', '<', $cutoff)
                    ->orWhere(function ($inner) use ($cutoff) {
                        $inner->whereNull('retention_date')
                            ->where('created_at', '<', $cutoff);
                    });
            });

        if ($dryRun) {
            $count = $baseQuery()->count();
            $this->info("Dry run: would prune {$count} audit log row(s) older than {$days} day(s).");

            return self::SUCCESS;
        }

        $pruned = 0;
        while (true) {
            $ids = $baseQuery()->limit($chunk)->pluck('id');
            if ($ids->isEmpty()) {
                break;
            }
            $deleted = AuditLog::withTrashed()->whereIn('id', $ids)->forceDelete();
            $pruned += $deleted;
            if ($deleted === 0 || $ids->count() < $chunk) {
                break;
            }
        }

        $this->info("Pruned {$pruned} audit log row(s) older than {$days} day(s).");

        return self::SUCCESS;
    }
}
