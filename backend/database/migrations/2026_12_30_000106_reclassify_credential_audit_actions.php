<?php

use App\Support\AuditReclassificationBackfill;
use Illuminate\Database\Migrations\Migration;

/**
 * Finding #107 backfill: credential-lifecycle, export and
 * webhook-security audit rows were written as 'internal', which plain
 * admins can read. Raise existing rows to their derived classification
 * (restricted for api_key_created/api_key_rotated, confidential for
 * api_key_revoked/check_in_export/webhook_auto_disabled and pattern
 * matches). Only ever raises; never lowers a row.
 *
 * Deploy-safety: this migration originally hung boot-time migrate
 * (ALTER TABLE DISABLE TRIGGER waiting indefinitely for an
 * ACCESS EXCLUSIVE lock held via the still-live previous instance),
 * so Render's port-scan timeout killed every backend deploy and the
 * backend froze on the old build. It now runs outside a transaction
 * through AuditReclassificationBackfill, which bounds lock waits
 * and defers (loudly) instead of hanging; rerun
 * `php artisan audit:reclassify-credential-actions` if deferred.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        AuditReclassificationBackfill::run();
    }

    public function down(): void
    {
        // Intentionally irreversible: lowering classifications would
        // re-expose credential/export activity to plain admins.
    }
};
