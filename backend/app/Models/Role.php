<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Factories\HasFactory;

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
}
