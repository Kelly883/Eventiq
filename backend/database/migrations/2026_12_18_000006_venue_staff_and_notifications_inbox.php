<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Venue door-staff + notifications inbox:
 *  - ensure the `venue_staff` role row exists (also seeded by
 *    RolesSeeder; assignment grants it, see VenueStaffController),
 *  - ensure event_venue_staff exists and carries a stable `id`
 *    (assignment id in the API) plus unique(event_id,user_id),
 *  - create the notifications inbox table (uuid id, dedupe_key for
 *    idempotent writers: order confirmation, reminders, check-in).
 *
 * Neon pooler lesson (25P02): NO transaction. Every step is guarded
 * (hasTable/hasColumn/exists checks) so a rerun after a partial
 * apply resumes instead of failing.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $this->ensureVenueStaffRole();
        $this->ensureEventVenueStaff();
        $this->ensureNotifications();
    }

    public function down(): void
    {
        Schema::dropIfExists('notifications');
        // event_venue_staff / venue_staff role predate this migration
        // on some installs; only the added id column is ours.
        if (Schema::hasTable('event_venue_staff') && Schema::hasColumn('event_venue_staff', 'id')) {
            try {
                Schema::table('event_venue_staff', fn (Blueprint $t) => $t->dropColumn('id'));
            } catch (\Throwable) {
                // Best effort: column may be part of a PK on some installs.
            }
        }
    }

    private function ensureVenueStaffRole(): void
    {
        if (! Schema::hasTable('roles')) {
            return;
        }
        if (DB::table('roles')->where('name', 'venue_staff')->exists()) {
            return;
        }
        $row = ['name' => 'venue_staff'];
        if (Schema::hasColumn('roles', 'description')) {
            $row['description'] = 'Venue door staff (check-in for assigned events)';
        }
        if (Schema::hasColumn('roles', 'isSystemRole')) {
            $row['isSystemRole'] = true;
        }
        if (Schema::hasColumn('roles', 'created_at')) {
            $row['created_at'] = now();
            $row['updated_at'] = now();
        }
        try {
            DB::table('roles')->insert($row);
        } catch (\Throwable) {
            // Concurrent insert won the race; unique(name) keeps one row.
        }
    }

    private function ensureEventVenueStaff(): void
    {
        if (! Schema::hasTable('event_venue_staff')) {
            Schema::create('event_venue_staff', function (Blueprint $table) {
                $table->id();
                $table->foreignId('event_id')->constrained()->cascadeOnDelete();
                $table->foreignUuid('user_id')->constrained()->cascadeOnDelete();
                $table->timestamps();
                $table->unique(['event_id', 'user_id']);
            });

            return;
        }

        if (! Schema::hasColumn('event_venue_staff', 'id')) {
            $driver = DB::connection()->getDriverName();
            if ($driver === 'pgsql') {
                DB::statement('ALTER TABLE event_venue_staff ADD COLUMN IF NOT EXISTS id BIGSERIAL');
            } elseif ($driver === 'mysql') {
                DB::statement('ALTER TABLE event_venue_staff ADD COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE');
            } else { // sqlite: no serial alter; add + backfill from rowid
                Schema::table('event_venue_staff', fn (Blueprint $t) => $t->unsignedBigInteger('id')->nullable());
                DB::statement('UPDATE event_venue_staff SET id = rowid WHERE id IS NULL');
            }
            try {
                Schema::table('event_venue_staff', fn (Blueprint $t) => $t->unique('id', 'event_venue_staff_id_unique'));
            } catch (\Throwable) {
                // Unique index already present (partial rerun).
            }
        }

        // Idempotent assignment needs unique(event_id,user_id); the
        // original migration made it the PK, later installs may not.
        try {
            Schema::table('event_venue_staff', fn (Blueprint $t) => $t->unique(['event_id', 'user_id'], 'event_venue_staff_event_user_unique'));
        } catch (\Throwable) {
            // PK / unique already enforces it.
        }
    }

    private function ensureNotifications(): void
    {
        if (! Schema::hasTable('notifications')) {
            Schema::create('notifications', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->foreignUuid('user_id')->constrained()->cascadeOnDelete();
                $table->string('type')->index();
                $table->string('title');
                $table->text('body')->nullable();
                $table->json('data')->nullable();
                // Idempotent writers (reminder sweep, order/check-in
                // hooks) dedupe on (user_id, dedupe_key); NULLs never
                // collide, so ad-hoc notifications always insert.
                $table->string('dedupe_key')->nullable();
                $table->timestamp('read_at')->nullable();
                $table->timestamp('created_at')->nullable();
                $table->unique(['user_id', 'dedupe_key']);
                $table->index(['user_id', 'read_at']);
                $table->index(['user_id', 'created_at']);
            });

            return;
        }

        // Pre-existing table (partial apply / manual create): add
        // whatever is missing, guarded per column.
        $columns = [
            'type' => fn (Blueprint $t) => $t->string('type')->default('general'),
            'title' => fn (Blueprint $t) => $t->string('title')->default(''),
            'body' => fn (Blueprint $t) => $t->text('body')->nullable(),
            'data' => fn (Blueprint $t) => $t->json('data')->nullable(),
            'dedupe_key' => fn (Blueprint $t) => $t->string('dedupe_key')->nullable(),
            'read_at' => fn (Blueprint $t) => $t->timestamp('read_at')->nullable(),
            'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
        ];
        foreach ($columns as $column => $definition) {
            if (! Schema::hasColumn('notifications', $column)) {
                Schema::table('notifications', $definition);
            }
        }
        try {
            Schema::table('notifications', fn (Blueprint $t) => $t->unique(['user_id', 'dedupe_key'], 'notifications_user_dedupe_unique'));
        } catch (\Throwable) {
            // Already present.
        }
    }
};
