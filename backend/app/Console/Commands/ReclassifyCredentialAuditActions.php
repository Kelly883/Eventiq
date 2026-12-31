<?php

namespace App\Console\Commands;

use App\Support\AuditReclassificationBackfill;
use Illuminate\Console\Command;

/**
 * Rerun the finding-#107 audit classification backfill.
 *
 * Migration 2026_12_30_000106 defers instead of hanging the deploy
 * when it cannot take the audit_logs lock; run this once the new
 * build is live (old instance gone) to finish the backfill.
 * Idempotent: only ever raises classifications.
 */
class ReclassifyCredentialAuditActions extends Command
{
    protected $signature = 'audit:reclassify-credential-actions';

    protected $description = 'Raise credential/export/webhook audit rows to their derived compliance classification (idempotent).';

    public function handle(): int
    {
        $result = AuditReclassificationBackfill::run();
        $this->info("Audit reclassification backfill: {$result}");

        return $result === 'deferred' ? self::FAILURE : self::SUCCESS;
    }
}
