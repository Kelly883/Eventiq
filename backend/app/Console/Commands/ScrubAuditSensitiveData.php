<?php

namespace App\Console\Commands;

use App\Support\AuditSanitizer;
use App\Support\AuditTargetNameResolver;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * One-off scrub of historical audit rows written before write-time
 * redaction existed. Rewrites JSON payload fields through
 * AuditSanitizer (irreversible) and can backfill target_name.
 *
 * audit_logs is append-only via DB triggers; this command disables
 * the prevent-update trigger for the duration of the rewrite and
 * re-enables it in a finally block (sqlite: drop + recreate with the
 * exact original SQL; Postgres: ALTER TABLE DISABLE/ENABLE TRIGGER).
 * MySQL is refused: run the equivalent manually with a DBA
 * (DROP TRIGGER trg_audit_logs_prevent_update; ...scrub...;
 * recreate the trigger from migration 2026_12_16_000005).
 */
class ScrubAuditSensitiveData extends Command
{
    protected $signature = 'audit:scrub-sensitive
        {--dry-run : Report rows/fields that would change without writing}
        {--backfill-target-names : Also fill missing target_name snapshots}
        {--chunk=500 : Rows per batch}';

    protected $description = 'Redact secrets from historical audit_logs payloads (and optionally backfill target_name).';

    private const JSON_FIELDS = ['geolocation', 'request_data', 'response_data', 'changed_fields', 'metadata'];

    private const SQLITE_TRIGGER_SQL = 'CREATE TRIGGER trg_audit_logs_prevent_update BEFORE UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, "audit_logs is immutable"); END';

    public function handle(): int
    {
        if (! Schema::hasTable('audit_logs')) {
            $this->error('audit_logs table does not exist.');

            return self::FAILURE;
        }

        $driver = DB::getDriverName();
        $dryRun = (bool) $this->option('dry-run');
        $backfill = (bool) $this->option('backfill-target-names');
        $chunk = max(1, (int) $this->option('chunk'));
        $hasTargetName = Schema::hasColumn('audit_logs', 'target_name');

        if (! $dryRun && $driver === 'mysql') {
            $this->error('MySQL scrub must be run manually with a DBA: drop trg_audit_logs_prevent_update, '
                .'rewrite payloads through AuditSanitizer, then recreate the trigger '
                .'(see migration 2026_12_16_000005_audit_hardening). Use --dry-run to size the job.');

            return self::FAILURE;
        }

        $scanned = 0;
        $changedRows = 0;
        $changedFields = 0;
        $quarantinedFields = 0;
        $backfilled = 0;

        $work = function () use ($dryRun, $backfill, $chunk, $hasTargetName, &$scanned, &$changedRows, &$changedFields, &$quarantinedFields, &$backfilled) {
            DB::table('audit_logs')->orderBy('id')->chunk($chunk, function ($rows) use (
                $dryRun, $backfill, $hasTargetName, &$scanned, &$changedRows, &$changedFields, &$quarantinedFields, &$backfilled
            ) {
                // Grouped target-name resolution for this chunk.
                $names = [];
                if ($backfill && $hasTargetName) {
                    $pairs = [];
                    foreach ($rows as $row) {
                        if (empty($row->target_name)) {
                            $pairs[] = [$row->target_type, $row->target_id];
                        }
                    }
                    $names = AuditTargetNameResolver::resolveMany($pairs);
                }

                foreach ($rows as $row) {
                    $scanned++;
                    $updates = [];

                    foreach (self::JSON_FIELDS as $field) {
                        $raw = $row->{$field} ?? null;
                        if ($raw === null) {
                            continue;
                        }
                        $decoded = is_string($raw) ? json_decode($raw, true) : $raw;
                        if ($decoded === null && json_last_error() !== JSON_ERROR_NONE) {
                            // Malformed legacy JSON cannot be key-scrubbed,
                            // so quarantine it: replace the whole field
                            // with a marker (no raw preview) rather than
                            // leaving possible secrets readable after a
                            // "successful" scrub.
                            $updates[$field] = json_encode(
                                ['_quarantined_malformed_json' => true],
                                JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
                            );
                            $changedFields++;
                            $quarantinedFields++;
                            continue;
                        }
                        if (AuditSanitizer::needsScrub($decoded)) {
                            $updates[$field] = json_encode(
                                AuditSanitizer::sanitizeJsonField($decoded),
                                JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
                            );
                            $changedFields++;
                        }
                    }

                    foreach (['description', 'error_message'] as $field) {
                        $raw = $row->{$field} ?? null;
                        if (is_string($raw) && AuditSanitizer::sanitizeString($raw) !== $raw) {
                            $updates[$field] = AuditSanitizer::sanitizeString($raw);
                            $changedFields++;
                        }
                    }

                    if ($backfill && $hasTargetName && empty($row->target_name)) {
                        $name = $names[$row->target_type.'|'.(string) $row->target_id] ?? null;
                        if ($name !== null) {
                            $updates['target_name'] = $name;
                            $backfilled++;
                        }
                    }

                    if ($updates !== []) {
                        $changedRows++;
                        if (! $dryRun) {
                            DB::table('audit_logs')->where('id', $row->id)->update($updates);
                        }
                    }
                }
            });
        };

        if ($dryRun) {
            $work();
            $this->info("Dry run: scanned {$scanned} row(s); {$changedRows} row(s) / {$changedFields} field(s) would be scrubbed"
                .($quarantinedFields ? " ({$quarantinedFields} malformed JSON field(s) would be quarantined)" : '')
                .($backfill ? "; {$backfilled} target_name(s) would be backfilled" : '').'.');

            return self::SUCCESS;
        }

        $this->withoutImmutabilityTrigger($driver, $work);

        $this->info("Scrubbed {$changedRows} row(s) / {$changedFields} field(s) of {$scanned} scanned"
            .($quarantinedFields ? " ({$quarantinedFields} malformed JSON field(s) quarantined)" : '')
            .($backfill ? "; backfilled {$backfilled} target_name(s)" : '').'.');

        return self::SUCCESS;
    }

    private function withoutImmutabilityTrigger(string $driver, callable $work): void
    {
        if ($driver === 'sqlite') {
            DB::statement('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update');
            try {
                $work();
            } finally {
                DB::statement('CREATE TRIGGER IF NOT EXISTS '.substr(self::SQLITE_TRIGGER_SQL, strlen('CREATE TRIGGER ')));
            }

            return;
        }

        if ($driver === 'pgsql') {
            DB::statement('ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_prevent_update');
            try {
                $work();
            } finally {
                DB::statement('ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_prevent_update');
            }

            return;
        }

        $work();
    }
}
