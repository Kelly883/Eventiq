<?php

use App\Support\AuditClassification;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Admin console hardening:
 *  - seeded superadmin system role + audit.view_restricted
 *    permission (granted to superadmin role). Existing privileged
 *    role rows minted by plain admins are adopted as system roles.
 *  - bootstrap: if no superadmin exists but active admins do, the
 *    earliest active admin gains the superadmin role (pivot only),
 *    so "only superadmins grant admin" cannot lock the platform.
 *  - users.must_change_password (creator-set admin passwords).
 *  - events.status_before_flag (unflag restores prior status).
 *  - admin_approval_requests (maker-checker queue).
 *  - admin_settings defaults for the now-wired consumers; the old
 *    seeded fraud pair (review 70 / auto-block 90, which never
 *    matched the scorer's 40/70) is corrected to canonical values
 *    only when both still hold exactly those seed values.
 *  - audit classification backfill for sensitive actions that
 *    were all written as 'internal'.
 *
 * Neon pooler lesson (25P02): NO transaction. Every step is
 * guarded (hasTable/hasColumn/exists checks) so a rerun after a
 * partial apply resumes instead of failing. New-table id columns
 * are strings with plain indexes — no FK type-mismatch risk.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $this->seedRolesAndPermission();
        $this->bootstrapSuperAdmin();
        $this->userColumns();
        $this->eventColumns();
        $this->approvalTable();
        $this->settingsDefaults();
        $this->auditTargetIdType();
        $this->tokenableIdType();
        $this->classificationBackfill();
    }

    public function down(): void
    {
        Schema::dropIfExists('admin_approval_requests');
        // Columns/roles/settings/backfill are additive and may hold
        // live security state: keep them.
    }

    private function seedRolesAndPermission(): void
    {
        if (! Schema::hasTable('roles')) {
            return;
        }

        $now = now();
        foreach ([
            'superadmin' => 'Super Administrator',
            'admin' => 'Administrator',
            'organizer' => 'Organizer',
            'attendee' => 'Attendee',
            'venue_staff' => 'Venue door staff (check-in for assigned events)',
        ] as $name => $description) {
            $existing = DB::table('roles')->where('name', $name)->first();
            if ($existing) {
                // Adopt minted privileged rows as system roles so
                // they can no longer be renamed/deleted/assigned
                // through custom-role endpoints.
                $update = [];
                if (Schema::hasColumn('roles', 'isSystemRole') && ! $existing->isSystemRole) {
                    $update['isSystemRole'] = true;
                }
                if ($update) {
                    DB::table('roles')->where('id', $existing->id)->update($update);
                }
                continue;
            }
            $row = ['name' => $name];
            foreach (['created_at', 'updated_at'] as $col) {
                if (Schema::hasColumn('roles', $col)) {
                    $row[$col] = $now;
                }
            }
            if (Schema::hasColumn('roles', 'description')) {
                $row['description'] = $description;
            }
            if (Schema::hasColumn('roles', 'isSystemRole')) {
                $row['isSystemRole'] = true;
            }
            DB::table('roles')->insert($row);
        }

        // Legacy superadmin spellings are privileged too.
        if (Schema::hasColumn('roles', 'isSystemRole')) {
            DB::table('roles')
                ->whereIn('name', ['super_admin', 'super-admin'])
                ->update(['isSystemRole' => true]);
        }

        if (! Schema::hasTable('permissions')) {
            return;
        }
        $permission = DB::table('permissions')->where('name', 'audit.view_restricted')->first();
        if (! $permission) {
            $row = ['name' => 'audit.view_restricted'];
            foreach (['created_at', 'updated_at'] as $col) {
                if (Schema::hasColumn('permissions', $col)) {
                    $row[$col] = $now;
                }
            }
            foreach (['description' => 'View confidential/restricted audit log rows', 'group' => 'audit', 'riskLevel' => 'high'] as $col => $val) {
                if (Schema::hasColumn('permissions', $col)) {
                    $row[$col] = $val;
                }
            }
            DB::table('permissions')->insert($row);
            $permission = DB::table('permissions')->where('name', 'audit.view_restricted')->first();
        }

        $superadmin = DB::table('roles')->where('name', 'superadmin')->first();
        if ($permission && $superadmin && Schema::hasTable('permission_role')) {
            $exists = DB::table('permission_role')
                ->where('permission_id', $permission->id)
                ->where('role_id', $superadmin->id)
                ->exists();
            if (! $exists) {
                DB::table('permission_role')->insert([
                    'permission_id' => $permission->id,
                    'role_id' => $superadmin->id,
                ]);
            }
        }
    }

    private function bootstrapSuperAdmin(): void
    {
        if (! Schema::hasTable('users') || ! Schema::hasTable('roles') || ! Schema::hasTable('role_user')) {
            return;
        }

        $superNames = ['superadmin', 'super_admin', 'super-admin'];
        $hasSuper = DB::table('users')->whereIn('role', $superNames)->exists()
            || DB::table('role_user')
                ->join('roles', 'roles.id', '=', 'role_user.role_id')
                ->whereIn('roles.name', $superNames)
                ->exists()
            || (Schema::hasColumn('users', 'role_id') && DB::table('users')
                ->join('roles', 'roles.id', '=', 'users.role_id')
                ->whereIn('roles.name', $superNames)
                ->exists());
        if ($hasSuper) {
            return;
        }

        // Audit 2026-12-30 #28: never silently promote the
        // earliest active admin — on a database seeded by the
        // 2026_09_26 render-admin migration that account is the
        // migration-seeded admin, and promoting it compounds the
        // known-credential finding (#1). Promotion now requires
        // the operator to name the account explicitly via
        // BOOTSTRAP_SUPERADMIN_EMAIL or BOOTSTRAP_SUPERADMIN_USER_ID
        // in the environment at migration time; unset = no
        // promotion (use admin:create / admin-setup instead).
        // Databases that already ran this migration are unaffected
        // by the edit — operators must verify who holds superadmin
        // there (the #1 corrective migration rotates the seeded
        // credential).
        $bootstrapEmail = trim((string) env('BOOTSTRAP_SUPERADMIN_EMAIL', ''));
        $bootstrapUserId = trim((string) env('BOOTSTRAP_SUPERADMIN_USER_ID', ''));
        if ($bootstrapEmail === '' && $bootstrapUserId === '') {
            return;
        }
        // Partial #28 guard: even an explicitly named bootstrap
        // must not silently re-promote the migration-seeded admin
        // (audit #1 account) unless the operator separately opts
        // in with BOOTSTRAP_ALLOW_SEEDED_ADMIN=1.
        if (mb_strtolower($bootstrapEmail) === 'keltech2025@gmail.com'
            && env('BOOTSTRAP_ALLOW_SEEDED_ADMIN') !== '1') {
            return;
        }

        $adminRoleIds = DB::table('roles')
            ->whereIn('name', ['admin', ...$superNames])
            ->pluck('id')
            ->all();
        $hasRoleId = Schema::hasColumn('users', 'role_id');
        $earliestQuery = DB::table('users')
            ->where(function ($q) use ($bootstrapEmail, $bootstrapUserId) {
                if ($bootstrapUserId !== '') {
                    $q->where('id', $bootstrapUserId);
                } else {
                    $q->whereRaw('LOWER(email) = ?', [mb_strtolower($bootstrapEmail)]);
                }
            })
            ->where(function ($q) use ($adminRoleIds, $hasRoleId) {
                $q->where('role', 'admin');
                if ($adminRoleIds) {
                    if ($hasRoleId) {
                        $q->orWhereIn('role_id', $adminRoleIds);
                    }
                    $q->orWhereIn('id', DB::table('role_user')
                        ->whereIn('role_id', $adminRoleIds)
                        ->select('user_id'));
                }
            });
        if (Schema::hasColumn('users', 'status')) {
            $earliestQuery->where('status', 'active');
        }
        if (Schema::hasColumn('users', 'created_at')) {
            $earliestQuery->orderBy('created_at');
        }
        $earliestAdmin = $earliestQuery->orderBy('id')->first();
        if (! $earliestAdmin) {
            return;
        }

        $superadmin = DB::table('roles')->where('name', 'superadmin')->first();
        if (! $superadmin) {
            return;
        }
        $exists = DB::table('role_user')
            ->where('user_id', $earliestAdmin->id)
            ->where('role_id', $superadmin->id)
            ->exists();
        if (! $exists) {
            DB::table('role_user')->insert([
                'user_id' => $earliestAdmin->id,
                'role_id' => $superadmin->id,
            ]);
        }
    }

    private function userColumns(): void
    {
        if (Schema::hasTable('users') && ! Schema::hasColumn('users', 'must_change_password')) {
            Schema::table('users', function (Blueprint $table) {
                $table->boolean('must_change_password')->default(false);
            });
        }
    }

    private function eventColumns(): void
    {
        if (Schema::hasTable('events') && ! Schema::hasColumn('events', 'status_before_flag')) {
            Schema::table('events', function (Blueprint $table) {
                $table->string('status_before_flag', 50)->nullable();
            });
        }
    }

    private function approvalTable(): void
    {
        if (Schema::hasTable('admin_approval_requests')) {
            return;
        }
        Schema::create('admin_approval_requests', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('type', 50)->index();
            $table->uuid('requester_id')->index();
            $table->string('target_type', 50)->nullable();
            $table->string('target_id')->nullable()->index();
            $table->json('payload')->nullable();
            $table->text('reason')->nullable();
            $table->string('status', 20)->default('pending')->index();
            $table->uuid('approved_by')->nullable()->index();
            $table->timestamp('resolved_at')->nullable();
            $table->timestamp('expires_at')->nullable();
            $table->timestamps();
            $table->index(['type', 'target_type', 'target_id', 'status'], 'admin_approvals_dedupe_idx');
        });
    }

    private function settingsDefaults(): void
    {
        if (! Schema::hasTable('admin_settings')) {
            return;
        }

        $defaults = [
            ['platform.maintenance_mode', false, 'boolean', 'platform', 'When true, non-admin traffic is blocked', true],
            ['payments.default_currency', 'NGN', 'string', 'payments', 'Default settlement/display currency', true],
            ['payments.platform_commission_percentage', 10, 'number', 'payments', 'Default platform commission percentage', true],
            ['fraud.auto_block_threshold', 70, 'number', 'fraud', 'Risk score at/above which transactions auto-block', true],
            ['fraud.review_threshold', 40, 'number', 'fraud', 'Risk score at/above which transactions need review', true],
            ['notifications.push_enabled', true, 'boolean', 'notifications', 'Master switch for push notifications', true],
            ['notifications.email_enabled', true, 'boolean', 'notifications', 'Master switch for transactional email', true],
        ];

        foreach ($defaults as [$key, $value, $type, $category, $description, $editable]) {
            if (DB::table('admin_settings')->where('setting_key', $key)->exists()) {
                continue;
            }
            $row = [
                'setting_key' => $key,
                'setting_value' => json_encode($value),
            ];
            if (Schema::hasColumn('admin_settings', 'id')) {
                $row['id'] = (string) \Illuminate\Support\Str::uuid();
            }
            foreach (['created_at', 'updated_at'] as $col) {
                if (Schema::hasColumn('admin_settings', $col)) {
                    $row[$col] = now();
                }
            }
            foreach (['value_type' => $type, 'category' => $category, 'description' => $description, 'is_editable' => $editable] as $col => $val) {
                if (Schema::hasColumn('admin_settings', $col)) {
                    $row[$col] = $val;
                }
            }
            DB::table('admin_settings')->insert($row);
        }

        // Correct the old inert seed pair (70/90) to the scorer's
        // canonical 40/70 now that thresholds are wired — only
        // when both still hold exactly the seed values, so a
        // deliberately tuned pair is untouched.
        $review = DB::table('admin_settings')->where('setting_key', 'fraud.review_threshold')->first();
        $block = DB::table('admin_settings')->where('setting_key', 'fraud.auto_block_threshold')->first();
        if ($review && $block
            && (float) json_decode($review->setting_value, true) === 70.0
            && (float) json_decode($block->setting_value, true) === 90.0) {
            $touch = Schema::hasColumn('admin_settings', 'updated_at')
                ? ['updated_at' => now()] : [];
            DB::table('admin_settings')->where('setting_key', 'fraud.review_threshold')
                ->update(['setting_value' => json_encode(40)] + $touch);
            DB::table('admin_settings')->where('setting_key', 'fraud.auto_block_threshold')
                ->update(['setting_value' => json_encode(70)] + $touch);
        }
    }

    /**
     * audit_logs.target_id is uuid on Postgres, but targets are
     * heterogeneous (bigint event/template ids, uuid users/tickets,
     * setting keys). Every audit write for a numeric target failed
     * on PG — silently, since writers catch — and poisoned any
     * surrounding transaction (25P02). Widen to varchar.
     */
    private function auditTargetIdType(): void
    {
        if (DB::getDriverName() !== 'pgsql' || ! Schema::hasTable('audit_logs')
            || ! Schema::hasColumn('audit_logs', 'target_id')) {
            return;
        }
        $type = DB::table('information_schema.columns')
            ->where('table_name', 'audit_logs')
            ->where('column_name', 'target_id')
            ->value('data_type');
        if ($type === 'uuid') {
            DB::statement('ALTER TABLE audit_logs ALTER COLUMN target_id TYPE varchar(255) USING target_id::text');
        }
    }

    /**
     * personal_access_tokens.tokenable_id is bigint while users.id
     * is uuid: Sanctum token create/delete for a user fails on
     * Postgres, and the caught failure poisons any surrounding
     * transaction (credential revocation on suspend/demote/role
     * delete). Widen to varchar like audit target_id.
     */
    private function tokenableIdType(): void
    {
        if (DB::getDriverName() !== 'pgsql' || ! Schema::hasTable('personal_access_tokens')
            || ! Schema::hasColumn('personal_access_tokens', 'tokenable_id')) {
            return;
        }
        $type = DB::table('information_schema.columns')
            ->where('table_name', 'personal_access_tokens')
            ->where('column_name', 'tokenable_id')
            ->value('data_type');
        if ($type === 'bigint') {
            DB::statement('ALTER TABLE personal_access_tokens ALTER COLUMN tokenable_id TYPE varchar(255) USING tokenable_id::text');
        }
    }

    private function classificationBackfill(): void
    {
        if (! Schema::hasTable('audit_logs')
            || ! Schema::hasColumn('audit_logs', 'compliance_classification')) {
            return;
        }

        // audit_logs is append-only via trg_audit_logs_prevent_update;
        // disable it for the backfill and always re-enable (same
        // pattern as audit:scrub-sensitive). Without this the
        // migration fails on Postgres wherever legacy rows exist.
        $driver = DB::getDriverName();
        $disabled = false;
        try {
            if ($driver === 'pgsql') {
                DB::statement('ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_prevent_update');
                $disabled = true;
            } elseif ($driver === 'sqlite') {
                DB::statement('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update');
                $disabled = true;
            }

            DB::table('audit_logs')
                ->whereIn('action', AuditClassification::restrictedActions())
                ->whereIn('compliance_classification', ['public', 'internal'])
                ->update(['compliance_classification' => 'restricted']);

            DB::table('audit_logs')
                ->whereIn('action', AuditClassification::confidentialActions())
                ->whereIn('compliance_classification', ['public', 'internal'])
                ->update(['compliance_classification' => 'confidential']);
        } catch (\Throwable $e) {
            // MySQL (trigger cannot be disabled in-place) or a
            // missing trigger: never fail the whole migration over
            // the backfill; new rows classify correctly at write.
            if ($driver !== 'mysql') {
                throw $e;
            }
        } finally {
            if ($disabled && $driver === 'pgsql') {
                DB::statement('ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_prevent_update');
            } elseif ($disabled && $driver === 'sqlite') {
                DB::statement('CREATE TRIGGER IF NOT EXISTS trg_audit_logs_prevent_update BEFORE UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, "audit_logs is immutable"); END');
            }
        }
    }
};
