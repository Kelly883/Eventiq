<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PRD 281: overlap is strict (start < newEnd AND end > newStart) —
 * touching windows (end == start) do not overlap. The 2026_09_16
 * triggers used inclusive BETWEEN, so a touching window that passed
 * the (now strict) controller check would abort at the DB layer.
 * Replace both triggers with the strict predicate. Idempotent.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('pricing_windows')) {
            return;
        }
        $driver = DB::getDriverName();
        if ($driver === 'sqlite') {
            DB::unprepared('DROP TRIGGER IF EXISTS trg_pricing_windows_prevent_overlap');
            DB::unprepared('DROP TRIGGER IF EXISTS trg_pricing_windows_prevent_overlap_update');
            DB::unprepared('
                CREATE TRIGGER trg_pricing_windows_prevent_overlap
                BEFORE INSERT ON pricing_windows FOR EACH ROW
                WHEN NEW.is_active = 1 AND NEW.deleted_at IS NULL
                BEGIN
                    SELECT CASE WHEN EXISTS (
                        SELECT 1 FROM pricing_windows
                        WHERE event_id = NEW.event_id
                           AND ticket_category_id = NEW.ticket_category_id
                           AND is_active = 1 AND deleted_at IS NULL
                           AND start_date_time < NEW.end_date_time
                           AND end_date_time > NEW.start_date_time
                    ) THEN RAISE(ABORT, "An active pricing window already exists for this ticket category with overlapping dates.") END;
                END');
            DB::unprepared('
                CREATE TRIGGER trg_pricing_windows_prevent_overlap_update
                BEFORE UPDATE ON pricing_windows FOR EACH ROW
                WHEN NEW.is_active = 1 AND NEW.deleted_at IS NULL
                BEGIN
                    SELECT CASE WHEN EXISTS (
                        SELECT 1 FROM pricing_windows
                        WHERE event_id = NEW.event_id
                           AND ticket_category_id = NEW.ticket_category_id
                           AND is_active = 1 AND deleted_at IS NULL
                           AND id != OLD.id
                           AND start_date_time < NEW.end_date_time
                           AND end_date_time > NEW.start_date_time
                    ) THEN RAISE(ABORT, "An active pricing window already exists for this ticket category with overlapping dates.") END;
                END');
        } elseif ($driver === 'pgsql') {
            foreach (['trg_pricing_windows_prevent_overlap', 'trg_pricing_windows_prevent_overlap_update'] as $fn) {
                $exclude = str_ends_with($fn, '_update') ? 'AND id != OLD.id' : '';
                DB::statement("DROP TRIGGER IF EXISTS {$fn} ON pricing_windows");
                DB::statement("
                    CREATE OR REPLACE FUNCTION {$fn}() RETURNS trigger LANGUAGE plpgsql AS \$\$
                    BEGIN
                        IF NEW.is_active = true AND NEW.deleted_at IS NULL THEN
                            IF EXISTS (
                                SELECT 1 FROM pricing_windows
                                WHERE event_id = NEW.event_id
                                  AND ticket_category_id = NEW.ticket_category_id
                                  AND is_active = true AND deleted_at IS NULL {$exclude}
                                  AND start_date_time < NEW.end_date_time
                                  AND end_date_time > NEW.start_date_time
                            ) THEN
                                RAISE EXCEPTION 'An active pricing window already exists for this ticket category with overlapping dates.' USING ERRCODE = 'P0001';
                            END IF;
                        END IF;
                        RETURN NEW;
                    END; \$\$");
                $timing = str_ends_with($fn, '_update') ? 'UPDATE' : 'INSERT';
                DB::statement("CREATE TRIGGER {$fn} BEFORE {$timing} ON pricing_windows FOR EACH ROW EXECUTE FUNCTION {$fn}()");
            }
        }
    }

    public function down(): void
    {
        // Strict predicate is a superset-safe relaxation; restoring the
        // inclusive trigger would re-break touching windows. No-op.
    }
};
