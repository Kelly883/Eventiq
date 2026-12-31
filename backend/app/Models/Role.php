<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Support\Facades\DB;

class Role extends Model
{
    use HasFactory;

    /**
     * Names that confer (or could be mistaken for) privilege. Only
     * the seeded system roles may carry them; creating or renaming
     * a custom role to one of these was a plain-admin path to mint
     * a superadmin. Compared case-insensitively, trimmed.
     */
    public const RESERVED_NAMES = [
        'admin', 'administrator', 'superadmin', 'super_admin', 'super-admin',
        'super administrator', 'root', 'system', 'owner',
        // Functional system roles: a custom role with one of these
        // names confers organizer/venue capabilities by name
        // (hasRole('organizer') checks) without onboarding/KYC.
        'organizer', 'venue_staff', 'attendee',
    ];

    /** Names that actually grant admin/superadmin privilege. */
    public const PRIVILEGED_NAMES = ['admin', 'superadmin', 'super_admin', 'super-admin'];

    public const SUPERADMIN_NAMES = ['superadmin', 'super_admin', 'super-admin'];

    public static function normalizeName(?string $name): string
    {
        return strtolower(trim((string) $name));
    }

    public static function isReservedName(?string $name): bool
    {
        return in_array(self::normalizeName($name), self::RESERVED_NAMES, true);
    }

    public static function isPrivilegedName(?string $name): bool
    {
        return in_array(self::normalizeName($name), self::PRIVILEGED_NAMES, true);
    }

    public static function isSuperAdminName(?string $name): bool
    {
        return in_array(self::normalizeName($name), self::SUPERADMIN_NAMES, true);
    }

    public function isPrivileged(): bool
    {
        return self::isPrivilegedName($this->name);
    }

    public function isSuperAdminRole(): bool
    {
        return self::isSuperAdminName($this->name);
    }

    protected $fillable = [
        'name',
        'description',
        'permissions',
        'isSystemRole',
    ];

    protected $casts = [
        'permissions' => 'array',
        'isSystemRole' => 'boolean',
    ];

    /**
     * Fetch a system role by name, creating it when absent.
     *
     * Deliberately NOT firstOrCreate(): that catches a unique
     * violation from its insert and re-queries, which on Postgres
     * poisons an enclosing transaction (25P02 "current transaction
     * is aborted") whenever the insert collides for a reason other
     * than the name — e.g. the roles id sequence lagging behind
     * max(id) after explicit-id seeding in production, which made
     * POST /organizers/become 500 on every retry. insertOrIgnore
     * (ON CONFLICT DO NOTHING) never aborts a transaction; if the
     * row is still missing afterwards on Postgres, the id sequence
     * is resynced to max(id) and the insert retried once.
     */
    public static function ensureByName(string $name, ?string $description = null): self
    {
        $role = static::where('name', $name)->first();
        if ($role) {
            return $role;
        }

        // roles.description/timestamps (2026_07_04_000200) and
        // isSystemRole (2026_07_20_010000) are migration-
        // guaranteed: no Schema::hasColumn probes in submit
        // paths that ensure a role (Neon pooler 25P02 class).
        $row = [
            'name' => $name,
            'description' => $description ?? $name,
            'isSystemRole' => true,
            'created_at' => now(),
            'updated_at' => now(),
        ];

        DB::table('roles')->insertOrIgnore($row);
        $role = static::where('name', $name)->first();
        if ($role) {
            return $role;
        }

        if (DB::connection()->getDriverName() === 'pgsql') {
            // Insert was ignored on a non-name unique conflict (the
            // lagging-sequence PK collision): resync and retry.
            DB::statement(
                "SELECT setval(pg_get_serial_sequence('roles', 'id'), "
                ."COALESCE((SELECT MAX(id) FROM roles), 0) + 1, false)"
            );
            DB::table('roles')->insertOrIgnore($row);
            $role = static::where('name', $name)->first();
            if ($role) {
                return $role;
            }
        }

        throw new \RuntimeException("Unable to ensure role '{$name}' exists.");
    }

    public function permissions(): BelongsToMany
    {
        return $this->belongsToMany(Permission::class);
    }

    public function users(): BelongsToMany
    {
        return $this->belongsToMany(User::class);
    }

    public function canAssignRole(): bool
    {
        return ! $this->isSystemRole;
    }

    public function getPermissionNames(): array
    {
        return $this->permissions()->pluck('name')->toArray();
    }

    /**
     * High-risk permissions carried by this role (audit
     * 2026-12-30 #18). Assigning such a role is an indirect grant
     * of those permissions, so every assignment path must apply
     * the same superadmin + confirmation + reason policy as a
     * direct high-risk grant (UserManagementController::
     * updatePermissions). audit.view_restricted / admin-access
     * count as high-risk by name even if their riskLevel row was
     * never classified, mirroring PermissionController.
     *
     * @return array<int, string>
     */
    public function highRiskPermissionNames(): array
    {
        return $this->permissions()->get()
            ->filter(fn ($perm) => $perm->isHighRisk()
                || in_array(strtolower((string) $perm->name), ['audit.view_restricted', 'admin-access'], true))
            ->pluck('name')
            ->values()
            ->all();
    }
}
