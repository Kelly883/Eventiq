<?php

namespace App\Models;

// use Illuminate\Contracts\Auth\MustVerifyEmail;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasManyThrough;
use Illuminate\Database\Eloquent\Relations\HasOne;
use App\Notifications\ResetPassword as ResetPasswordNotification;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

class User extends Authenticatable
{
    use HasApiTokens, HasFactory, HasUuids, Notifiable;

    public $incrementing = false;
    protected $keyType = 'string';

    /**
     * The attributes that are mass assignable.
     *
     * @var array<int, string>
     */
    // role/role_id/status/suspension_*/two_factor_*/permissions are
    // deliberately NOT mass-assignable: privileged fields are set
    // explicitly (forceFill / admin endpoints / assignRole) so a
    // mass-assignment bug can never grant admin or leak 2FA secrets.
    protected $fillable = [
        'name',
        'email',
        'phone',
        'avatar_url',
        'passwordHash',
        'emailVerified',
        'lastLoginAt',
        'password_changed_at',
        'paystack_customer_code',
        'flutterwave_customer_id',
        'default_payment_gateway',
        'default_payment_method_id',
        'trial_ends_at',
        'admin_last_used_at',
    ];

    /**
     * The attributes that should be hidden for serialization.
     *
     * @var array<int, string>
     */
    protected $hidden = [
        'passwordHash',
        'remember_token',
        'pending_email_token_hash',
        'two_factor_secret',
        'two_factor_recovery_codes',
        'two_factor_confirmed_at',
        'two_factor_last_counter',
        'permissions',
    ];

    protected static function booted(): void
    {
        // Any password or email change invalidates outstanding
        // password-reset links: a reset token mailed before the
        // change (possibly to a compromised mailbox / requested by
        // an attacker) must not remain a live credential afterwards.
        // Centralised here so every path — self-service change,
        // email verification, admin reset, anonymisation — is
        // covered, not just the controllers that remembered.
        static::updating(function (User $user) {
            if (! $user->isDirty('passwordHash') && ! $user->isDirty('email')) {
                return;
            }
            // password_reset_tokens is migration-guaranteed; no
            // Schema introspection in the submit path (Neon
            // pooler 25P02 shape). Single autocommit UPDATE.
            PasswordResetToken::where('userId', $user->getKey())
                ->whereNull('usedAt')
                ->update(['usedAt' => now()]);
        });
    }

    public function __construct(array $attributes = [])
    {
        parent::__construct($attributes);

        // Opportunistic self-heal: legacy `role` string set without role_id
        // (old seeders / setup flows) → backfill role_id on save so
        // roleRelation() and roles() stay consistent.
        $this->saving(function (): void {
            if (empty($this->role_id) && ! empty($this->role)) {
                $roleId = Role::where('name', $this->role)->value('id');
                if ($roleId) {
                    $this->role_id = $roleId;
                }
            }
        });
    }

    /**
     * Override: the auth column is `passwordHash`, not `password`.
     */
    public function getAuthPassword(): string
    {
        return $this->passwordHash ?? '';
    }

    /**
     * Send the password reset notification to the user with the SPA-aware
     * notification (the default build a Blade route('password.reset') link
     * that does not exist in this API-only backend).
     */
    public function sendPasswordResetNotification($token): void
    {
        $this->notify(new ResetPasswordNotification($token));
    }

    /**
     * Get the attributes that should be cast.
     *
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'emailVerified' => 'boolean',
            'lastLoginAt' => 'datetime',
            'password_changed_at' => 'datetime',
            'trial_ends_at' => 'datetime',
            'email_verified_at' => 'datetime',
            'pending_email_expires_at' => 'datetime',
            'anonymized_at' => 'datetime',
            'admin_last_used_at' => 'datetime',
            'two_factor_confirmed_at' => 'datetime',
            'suspension_date' => 'datetime',
            'suspended_until' => 'datetime',
            'must_change_password' => 'boolean',
            'two_factor_confirmed_at' => 'datetime',
        ];
    }

    public function roles(): BelongsToMany
    {
        return $this->belongsToMany(Role::class);
    }

    /**
     * Backfill role_id (legacy `role` string → roles.id) and the role_user
     * pivot row when either is missing, then (re)load the role relations so
     * `roles` / `roleRelation` are always complete in API payloads.
     *
     * Several creation paths (seeders, the render-admin migration,
     * AdminSetupController) historically set only `role` / `role_id` without
     * attaching the pivot row — or vice versa — which left role checks that
     * read `user.roles` (frontend guards, AdminPolicy via hasRole()) blind.
     * Idempotent: no-ops when the row is already consistent.
     *
     * Canonical order: primary `role_id` first, then remaining pivot rows
     * by name — so the first element of `roles` matches `roleRelation`.
     *
     * @return $this
     */
    public function refreshRoles(): self
    {
        if (! \Illuminate\Support\Facades\Schema::hasTable('roles')
            || ! \Illuminate\Support\Facades\Schema::hasTable('role_user')) {
            return $this->load('roles', 'roleRelation');
        }

        // 1) Repair role_id from the legacy `role` string.
        if (empty($this->role_id) && ! empty($this->role)) {
            // ensureByName, not firstOrCreate: a unique-collision
            // re-query poisons an enclosing Postgres transaction.
            $primary = Role::ensureByName($this->role, $this->role);
            $this->role_id = $primary->id;
            $this->save();
        }

        // 2) Ensure the pivot row for the primary role exists.
        $primaryId = $this->role_id
            ?? $this->roles()->where('name', $this->role)->value('roles.id')
            ?? null;

        if ($primaryId) {
            $this->roles()->syncWithoutDetaching([$primaryId]);
        } elseif (! empty($this->role) && $primary = Role::where('name', $this->role)->first()) {
            $this->roles()->syncWithoutDetaching([$primary->id]);
        }

        // 3) Reload relations in canonical order (primary first).
        $this->load(['roles' => fn ($q) => $q->orderBy('name'), 'roleRelation']);

        $loaded = $this->relationLoaded('roles') ? $this->roles->keyBy('id') : collect();
        if ($this->role_id && $loaded->has($this->role_id)) {
            $primaryRole = $loaded->get($this->role_id);
            $this->setRelation(
                'roles',
                $this->roles->sortBy([
                    fn ($a) => $a->id === $this->role_id ? 0 : 1,
                    fn ($a, $b) => [$a->name ?? '', $b->name ?? ''] <=> [$b->name ?? '', $a->name ?? ''],
                ])->values()
            );
        }

        return $this;
    }

    public function roleRelation(): BelongsTo
    {
        return $this->belongsTo(Role::class, 'role_id');
    }

    public function permissions(): BelongsToMany
    {
        return $this->belongsToMany(Permission::class);
    }

    public function sessions(): HasMany
    {
        return $this->hasMany(Session::class, 'userId');
    }

    public function passwordResetTokens(): HasMany
    {
        return $this->hasMany(PasswordResetToken::class, 'userId');
    }

    public function refundRequests(): HasMany
    {
        return $this->hasMany(\App\Features\Refunds\Models\RefundRequest::class);
    }

    public function refundAppeals(): HasMany
    {
        return $this->hasMany(\App\Features\Refunds\Models\RefundAppeal::class);
    }

    /** Canonical privileged role spellings (one definition everywhere). */
    public const SUPERADMIN_ROLE_NAMES = ['superadmin', 'super_admin', 'super-admin'];

    public const ADMIN_ROLE_NAMES = ['admin', 'superadmin', 'super_admin', 'super-admin'];

    public function hasRole(string $roleName): bool
    {
        // Unified definition: a superadmin IS an admin for every
        // hasRole('admin') authorize check (middleware, policies,
        // controllers previously disagreed on this).
        if ($roleName === 'admin') {
            // Raw check first: plain admins avoid the superadmin
            // query on every request.
            return $this->role === 'admin' || $this->hasRoleRaw('admin') || $this->isSuperAdmin();
        }
        if (in_array($roleName, self::SUPERADMIN_ROLE_NAMES, true)) {
            return $this->isSuperAdmin();
        }

        return $this->hasRoleRaw($roleName);
    }

    /** Exact role-name check across role_id + pivot, no aliasing. */
    public function hasRoleRaw(string $roleName): bool
    {
        if ($this->relationLoaded('roleRelation') && $this->roleRelation !== null && $this->roleRelation->name === $roleName) {
            return true;
        }

        if ($this->relationLoaded('roles') && $this->roles->contains('name', $roleName)) {
            return true;
        }

        if ($this->relationLoaded('roleRelation') && $this->relationLoaded('roles')) {
            return false;
        }

        if (!$this->exists) {
            return false;
        }

        $userId = $this->getKey();

        return Role::query()
            ->where('roles.name', $roleName)
            ->where(function ($query) use ($userId) {
                $query->whereExists(function ($subquery) use ($userId) {
                    $subquery->selectRaw('1')
                        ->from('role_user')
                        ->whereColumn('role_user.role_id', 'roles.id')
                        ->where('role_user.user_id', $userId);
                })->orWhereExists(function ($subquery) use ($userId) {
                    $subquery->selectRaw('1')
                        ->from('users')
                        ->whereColumn('users.role_id', 'roles.id')
                        ->where('users.id', $userId);
                });
            })
            ->exists();
    }

    public function assignRole(string $roleName): self
    {
        $role = Role::where('name', $roleName)->firstOrFail();

        $this->roles()->syncWithoutDetaching([$role->id]);

        // Keep the legacy `role` column + role_id consistent with the
        // pivot: fill them when empty, and always promote when the
        // assigned role is admin (primary role becomes admin).
        if (empty($this->role_id) || in_array($roleName, self::ADMIN_ROLE_NAMES, true)) {
            $this->forceFill(['role_id' => $role->id, 'role' => $role->name])->save();
        } elseif (empty($this->role)) {
            $this->forceFill(['role' => $role->name])->save();
        }

        return $this->refreshRoles();
    }

    public function hasPermission(string $permissionName): bool
    {
        // Check direct permission or via role
        return $this->permissions()->where('name', $permissionName)->exists() ||
               $this->roles()->whereHas('permissions', function ($q) use ($permissionName) {
                   $q->where('name', $permissionName);
               })->exists();
    }

    public function isAdmin(): bool
    {
        // Reconciled sources of truth: role_id/pivot (hasRole) OR the
        // legacy `role` column. The column is no longer mass-assignable,
        // so it can only be set by trusted code (seeders, setup, admin
        // endpoints) — trusting it here keeps those accounts working.
        // Superadmins are admins for route-gating purposes.
        return $this->role === 'admin' || $this->hasRole('admin') || $this->isSuperAdmin();
    }

    private ?bool $superAdminCache = null;

    /**
     * Superadmin: the highest privilege tier. Granted ONLY by a
     * superadmin role (role column, role_id, or pivot; every legacy
     * spelling). The 'audit.view_restricted' permission deliberately
     * does NOT make anyone a superadmin or an admin — it only widens
     * audit visibility (see canViewRestrictedAudit()).
     */
    public function isSuperAdmin(): bool
    {
        if ($this->superAdminCache !== null) {
            return $this->superAdminCache;
        }

        if (in_array($this->role, self::SUPERADMIN_ROLE_NAMES, true)) {
            return $this->superAdminCache = true;
        }

        if (! $this->exists) {
            return $this->superAdminCache = false;
        }

        try {
            $userId = $this->getKey();
            $result = Role::query()
                ->whereIn('roles.name', self::SUPERADMIN_ROLE_NAMES)
                ->where(function ($query) use ($userId) {
                    $query->whereExists(function ($subquery) use ($userId) {
                        $subquery->selectRaw('1')
                            ->from('role_user')
                            ->whereColumn('role_user.role_id', 'roles.id')
                            ->where('role_user.user_id', $userId);
                    })->orWhereExists(function ($subquery) use ($userId) {
                        $subquery->selectRaw('1')
                            ->from('users')
                            ->whereColumn('users.role_id', 'roles.id')
                            ->where('users.id', $userId);
                    });
                })
                ->exists();
        } catch (\Throwable) {
            $result = false;
        }

        return $this->superAdminCache = $result;
    }

    /**
     * Restricted/confidential audit visibility: superadmins, plus
     * holders of the explicit 'audit.view_restricted' permission.
     * The permission alone grants no admin access anywhere else.
     */
    private ?bool $restrictedAuditCache = null;

    public function canViewRestrictedAudit(): bool
    {
        if ($this->restrictedAuditCache !== null) {
            return $this->restrictedAuditCache;
        }
        if ($this->isSuperAdmin()) {
            return $this->restrictedAuditCache = true;
        }
        if (! $this->exists) {
            return $this->restrictedAuditCache = false;
        }
        try {
            // One query: direct grant, pivot-role grant, or
            // primary-role (role_id) grant.
            $userId = $this->getKey();
            $roleId = $this->role_id;
            $result = \Illuminate\Support\Facades\DB::table('permissions')
                ->where('permissions.name', 'audit.view_restricted')
                ->where(function ($query) use ($userId, $roleId) {
                    $query->whereExists(function ($sub) use ($userId) {
                        $sub->selectRaw('1')->from('permission_user')
                            ->whereColumn('permission_user.permission_id', 'permissions.id')
                            ->where('permission_user.user_id', $userId);
                    })->orWhereExists(function ($sub) use ($userId) {
                        $sub->selectRaw('1')->from('permission_role')
                            ->join('role_user', 'role_user.role_id', '=', 'permission_role.role_id')
                            ->whereColumn('permission_role.permission_id', 'permissions.id')
                            ->where('role_user.user_id', $userId);
                    });
                    if ($roleId) {
                        $query->orWhereExists(function ($sub) use ($roleId) {
                            $sub->selectRaw('1')->from('permission_role')
                                ->whereColumn('permission_role.permission_id', 'permissions.id')
                                ->where('permission_role.role_id', $roleId);
                        });
                    }
                })
                ->exists();
        } catch (\Throwable) {
            $result = false;
        }

        return $this->restrictedAuditCache = $result;
    }

    public function isActiveAccount(): bool
    {
        return ($this->status ?? 'active') === 'active' && ! $this->isSuspended();
    }

    public function isSuspended(): bool
    {
        return $this->status === 'suspended'
            && (empty($this->suspended_until) || $this->suspended_until->isFuture());
    }

    public function organizer(): \Illuminate\Database\Eloquent\Relations\HasOne
    {
        return $this->hasOne(Organizer::class);
    }

    public function webhooks(): HasManyThrough
    {
        return $this->hasManyThrough(Webhook::class, Organizer::class, 'user_id', 'organizer_id', 'id', 'id');
    }

    public function assignedCheckInEvents(): BelongsToMany
    {
        return $this->belongsToMany(Event::class, 'event_venue_staff')->withTimestamps();
    }

    public function accessibilityPreference(): HasOne
    {
        return $this->hasOne(AccessibilityPreference::class);
    }

    public function languagePreference(): HasOne
    {
        return $this->hasOne(LanguagePreference::class);
    }

    public function pushNotificationDevices(): HasMany
    {
        return $this->hasMany(\App\Features\PushNotifications\Models\PushNotificationDevice::class);
    }

    public function deliveryPreferences(): HasOne
    {
        return $this->hasOne(\App\Features\PushNotifications\Models\DeliveryPreferences::class);
    }

    public function paymentMethods(): \Illuminate\Database\Eloquent\Relations\HasMany
    {
        return $this->hasMany(\App\Features\Payment\Models\PaymentMethod::class);
    }

    /**
     * Deterministic across per-gateway defaults: explicit
     * default_payment_method_id, then the preferred gateway's default,
     * then any default in stable order.
     */
    public function getDefaultPaymentMethod(): ?\App\Features\Payment\Models\PaymentMethod
    {
        if ($this->default_payment_method_id) {
            $explicit = $this->paymentMethods()->whereKey($this->default_payment_method_id)->first();
            if ($explicit) {
                return $explicit;
            }
        }
        $preferredGateway = $this->default_payment_gateway ?: config('payment.default', 'paystack');
        if ($preferredGateway) {
            $preferred = $this->getDefaultPaymentMethodForGateway($preferredGateway);
            if ($preferred) {
                return $preferred;
            }
        }

        return $this->paymentMethods()->where('is_default', true)
            ->orderBy('gateway')->orderBy('created_at')->first();
    }

    public function getDefaultPaymentMethodForGateway(string $gateway): ?\App\Features\Payment\Models\PaymentMethod
    {
        return $this->paymentMethods()
            ->where('gateway', $gateway)
            ->where('is_default', true)
            ->orderBy('created_at')
            ->first();
    }

    public function hasPaymentMethods(): bool
    {
        return $this->paymentMethods()->whereNull('deleted_at')->exists();
    }

    public function hasPaymentMethod(): bool
    {
        return $this->hasPaymentMethods();
    }

    public function hasPaystackPaymentMethod(): bool
    {
        return $this->paymentMethods()->where('gateway', 'paystack')->whereNull('deleted_at')->exists();
    }

    public function hasFlutterwavePaymentMethod(): bool
    {
        return $this->paymentMethods()->where('gateway', 'flutterwave')->whereNull('deleted_at')->exists();
    }

    public function hasPaystackCustomer(): bool
    {
        return ! empty($this->paystack_customer_code);
    }

    public function hasFlutterwaveCustomer(): bool
    {
        return ! empty($this->flutterwave_customer_id);
    }

    public function getPaystackCustomerReference(): ?string
    {
        return $this->paystack_customer_code ?: null;
    }

    public function getFlutterwaveCustomerReference(): ?string
    {
        return $this->flutterwave_customer_id ?: null;
    }

    /**
     * Get the dashboard preferences for the user (one-to-one).
     */
    public function dashboardPreferences(): \Illuminate\Database\Eloquent\Relations\HasOne
    {
        return $this->hasOne(\App\Features\Dashboard\Models\UserDashboardPreference::class, 'user_id', 'id');
    }

    public function auditLogs(): \Illuminate\Database\Eloquent\Relations\HasMany
    {
        return $this->hasMany(\App\Models\AuditLog::class);
    }

    public function adminAuditLogs(): \Illuminate\Database\Eloquent\Relations\HasMany
    {
        return $this->hasMany(\App\Features\admin\Models\AuditLog::class);
    }

    public function scopeByRole($query, string $role)
    {
        return $query->where('role', $role);
    }

    public function scopeByStatus($query, string $status)
    {
        return $query->where('status', $status);
    }

    public function scopeActive($query)
    {
        return $query->where('status', 'active');
    }

    public function scopeSuspended($query)
    {
        return $query->where('status', 'suspended');
    }

    public function scopePending($query)
    {
        return $query->where('status', 'pending');
    }

    public function scopeAdmins($query)
    {
        return $query->where(function ($q) {
            $q->whereIn('role', self::ADMIN_ROLE_NAMES)
                ->orWhereHas('roles', fn ($r) => $r->whereIn('name', self::ADMIN_ROLE_NAMES))
                ->orWhereHas('roleRelation', fn ($r) => $r->whereIn('name', self::ADMIN_ROLE_NAMES));
        });
    }

    public function scopeSuperAdmins($query)
    {
        return $query->where(function ($q) {
            $q->whereIn('role', self::SUPERADMIN_ROLE_NAMES)
                ->orWhereHas('roles', fn ($r) => $r->whereIn('name', self::SUPERADMIN_ROLE_NAMES))
                ->orWhereHas('roleRelation', fn ($r) => $r->whereIn('name', self::SUPERADMIN_ROLE_NAMES));
        });
    }

    public function events(): HasMany
    {
        return $this->hasMany(Event::class, 'user_id');
    }

    public function orders(): HasMany
    {
        return $this->hasMany(\App\Features\Checkout\Models\Order::class, 'user_id');
    }

    public function payments(): HasMany
    {
        return $this->hasMany(\App\Features\Checkout\Models\Payment::class, 'user_id');
    }

    public function suspendedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'suspended_by');
    }

    public function getStatusBadgeColor(): string
    {
        return match ($this->status) {
            'active' => 'green',
            'suspended' => 'red',
            'pending' => 'yellow',
            default => 'gray',
        };
    }

    public function getStatusLabel(): string
    {
        return match ($this->status) {
            'active' => 'Active',
            'suspended' => 'Suspended',
            'pending' => 'Pending',
            default => ucfirst($this->status),
        };
    }

    public function isPasswordCorrect(string $password): bool
    {
        return ! empty($this->passwordHash) && \Illuminate\Support\Facades\Hash::check($password, $this->passwordHash);
    }

    public function invalidateAllSessions(): int
    {
        return $this->sessions()->whereNull('revokedAt')->update(['revokedAt' => now()]);
    }

    /** Revoke custom sessions AND Sanctum tokens (privilege/status change). */
    public function revokeAllCredentials(): void
    {
        $this->invalidateAllSessions();
        try {
            $this->tokens()->delete();
        } catch (\Throwable) {
            // personal_access_tokens may not exist in partial schemas.
        }
    }

    // two_factor_confirmed_at / two_factor_last_counter are
    // migration-guaranteed (2026_12_29_000002/3): no Schema
    // introspection in these submit paths, and no explicit
    // DB::transaction + lockForUpdate — that multi-statement shape
    // aborts SQLSTATE 25P02 on the Neon PgBouncer transaction-mode
    // pooler. Single-use is enforced by conditional-claim UPDATEs
    // (one autocommit statement whose WHERE re-checks the exact
    // state being consumed), so concurrent submissions of the same
    // code serialize on the row and only the first affects a row.

    /** Enabled = secret stored AND confirmed with a valid code. */
    public function hasTwoFactorEnabled(): bool
    {
        return ! empty($this->two_factor_secret)
            && ! empty($this->two_factor_confirmed_at);
    }

    /** Setup started but not yet confirmed — must not gate login. */
    public function hasPendingTwoFactor(): bool
    {
        return ! empty($this->two_factor_secret)
            && empty($this->two_factor_confirmed_at);
    }

    /**
     * Store a pending (unconfirmed) secret, encrypted at rest.
     * Conditional on not already enabled, so a setup racing a
     * confirm cannot downgrade an enabled factor back to pending.
     * Returns false when 2FA is already enabled.
     */
    public function beginTwoFactorSetup(string $secret): bool
    {
        $claimed = static::query()->whereKey($this->getKey())
            ->whereNull('two_factor_confirmed_at')
            ->update([
                'two_factor_secret' => \Illuminate\Support\Facades\Crypt::encryptString($secret),
                'two_factor_recovery_codes' => null,
                'two_factor_confirmed_at' => null,
                // Fresh secret: its counters start clean.
                'two_factor_last_counter' => null,
            ]);
        if ($claimed === 1) {
            $this->refresh();
        }

        return $claimed === 1;
    }

    /**
     * Confirm/enable: secret encrypted at rest, recovery codes
     * stored only as sha256 hashes (high-entropy random codes;
     * plaintext is shown to the user once by the caller).
     * $acceptedCounter is the TOTP step just consumed to confirm,
     * recorded so that same code cannot be replayed at login.
     */
    public function enableTwoFactor(string $secret, array $recoveryCodes, ?int $acceptedCounter = null): void
    {
        $fill = [
            'two_factor_secret' => \Illuminate\Support\Facades\Crypt::encryptString($secret),
            'two_factor_recovery_codes' => json_encode(array_map(
                fn ($c) => hash('sha256', self::normalizeRecoveryCode((string) $c)),
                $recoveryCodes
            )),
            'two_factor_confirmed_at' => now(),
        ];
        if ($acceptedCounter !== null) {
            $fill['two_factor_last_counter'] = $acceptedCounter;
        }
        $this->forceFill($fill)->save();
    }

    /**
     * Atomically confirm a pending setup: replay-checked TOTP
     * verification, then ONE conditional UPDATE that enables,
     * stores recovery hashes and records the consumed counter —
     * but only while the row still holds the exact pending secret
     * that was verified and is still unconfirmed with an older
     * counter. Two concurrent confirms (or a confirm racing a
     * fresh setup) cannot both succeed; the loser affects 0 rows.
     */
    public function confirmTwoFactorSetup(string $code, array $recoveryCodes): bool
    {
        $fresh = static::query()->whereKey($this->getKey())->first();
        if (! $fresh || $fresh->hasTwoFactorEnabled() || ! $fresh->hasPendingTwoFactor()) {
            return false;
        }
        $secret = $fresh->twoFactorSecret();
        $counter = $secret !== null
            ? \App\Support\Totp::verifyCounter($secret, $code)
            : null;
        if ($counter === null) {
            return false;
        }

        $claimed = static::query()->whereKey($this->getKey())
            ->where('two_factor_secret', $fresh->two_factor_secret)
            ->whereNull('two_factor_confirmed_at')
            ->where(function ($q) use ($counter) {
                $q->whereNull('two_factor_last_counter')
                    ->orWhere('two_factor_last_counter', '<', $counter);
            })
            ->update([
                'two_factor_secret' => \Illuminate\Support\Facades\Crypt::encryptString($secret),
                'two_factor_recovery_codes' => json_encode(array_map(
                    fn ($c) => hash('sha256', self::normalizeRecoveryCode((string) $c)),
                    $recoveryCodes
                )),
                'two_factor_confirmed_at' => now(),
                'two_factor_last_counter' => $counter,
            ]);
        if ($claimed !== 1) {
            return false;
        }
        $this->refresh();

        return true;
    }

    /**
     * Disable, conditional on the exact secret snapshot so a stale
     * disable cannot strip a factor re-enrolled in the meantime.
     * Returns false when nothing (or a different secret) was set.
     */
    public function disableTwoFactor(): bool
    {
        $query = static::query()->whereKey($this->getKey());
        if ($this->two_factor_secret === null) {
            $query->whereNull('two_factor_secret');
        } else {
            $query->where('two_factor_secret', $this->two_factor_secret);
        }
        $claimed = $query->update([
            'two_factor_secret' => null,
            'two_factor_recovery_codes' => null,
            'two_factor_confirmed_at' => null,
            'two_factor_last_counter' => null,
        ]);
        if ($claimed === 1) {
            $this->refresh();
        }

        return $claimed === 1;
    }

    /** Plaintext TOTP secret, or null. Legacy plaintext rows still read. */
    public function twoFactorSecret(): ?string
    {
        if (empty($this->two_factor_secret)) {
            return null;
        }
        try {
            return \Illuminate\Support\Facades\Crypt::decryptString($this->two_factor_secret);
        } catch (\Throwable) {
            // Legacy row stored before encryption: accept only a
            // plausible base32 secret; it is re-encrypted on the
            // next successful verification.
            $stored = strtoupper(preg_replace('/[\s=-]+/', '', (string) $this->two_factor_secret));

            return preg_match('/^[A-Z2-7]{16,}$/', $stored) ? $stored : null;
        }
    }

    /**
     * Verify a TOTP code or a single-use recovery code, atomically
     * via conditional-claim UPDATEs (no transaction/lock):
     *  - TOTP: the claim only lands while two_factor_last_counter
     *    is still below the presented step (and the secret is the
     *    one verified), so a replay inside the validity window —
     *    sequential or concurrent — affects 0 rows and fails.
     *  - Recovery: the claim only lands while the stored code list
     *    is still byte-identical to the snapshot containing the
     *    matched code, removing exactly that code; a concurrent
     *    reuse affects 0 rows and fails.
     */
    public function verifyTwoFactorCode(string $code): bool
    {
        $fresh = static::query()->whereKey($this->getKey())->first();
        if (! $fresh
            || (! $fresh->hasTwoFactorEnabled() && ! $fresh->hasPendingTwoFactor())) {
            return false;
        }

        $secret = $fresh->twoFactorSecret();
        $counter = $secret !== null
            ? \App\Support\Totp::verifyCounter($secret, $code)
            : null;
        if ($counter !== null) {
            $fill = ['two_factor_last_counter' => $counter];
            // Opportunistically encrypt a legacy plaintext secret
            // in the same claim statement.
            try {
                \Illuminate\Support\Facades\Crypt::decryptString((string) $fresh->two_factor_secret);
            } catch (\Throwable) {
                $fill['two_factor_secret'] = \Illuminate\Support\Facades\Crypt::encryptString($secret);
            }
            $claimed = static::query()->whereKey($this->getKey())
                ->where('two_factor_secret', $fresh->two_factor_secret)
                ->where(function ($q) use ($counter) {
                    $q->whereNull('two_factor_last_counter')
                        ->orWhere('two_factor_last_counter', '<', $counter);
                })
                ->update($fill);
            if ($claimed !== 1) {
                return false; // replay of an already-consumed step
            }
            $this->refresh();

            return true;
        }

        if (! $fresh->hasTwoFactorEnabled()) {
            return false; // recovery codes exist only once enabled
        }
        $normalized = self::normalizeRecoveryCode($code);
        if ($normalized === '') {
            return false;
        }
        $hash = hash('sha256', $normalized);
        $stored = $fresh->getTwoFactorRecoveryCodes();
        foreach ($stored as $i => $entry) {
            $entry = (string) $entry;
            // Hashed entries, plus legacy plaintext entries.
            if (hash_equals($entry, $hash)
                || hash_equals(self::normalizeRecoveryCode($entry), $normalized)) {
                unset($stored[$i]);
                $claimed = static::query()->whereKey($this->getKey())
                    ->whereNotNull('two_factor_confirmed_at')
                    ->where('two_factor_recovery_codes', $fresh->two_factor_recovery_codes)
                    ->update([
                        'two_factor_recovery_codes' => json_encode(array_values($stored)),
                    ]);
                if ($claimed !== 1) {
                    return false; // concurrent reuse won the claim
                }
                $this->refresh();

                return true;
            }
        }

        return false;
    }

    private static function normalizeRecoveryCode(string $code): string
    {
        return strtoupper(preg_replace('/[^A-Za-z0-9]+/', '', trim($code)));
    }

    /** Stored recovery-code hashes (never plaintext). */
    public function getTwoFactorRecoveryCodes(): array
    {
        return json_decode($this->two_factor_recovery_codes ?? '', true) ?: [];
    }

    public function replaceTwoFactorRecoveryCodes(array $recoveryCodes): void
    {
        $this->forceFill([
            'two_factor_recovery_codes' => json_encode(array_map(
                fn ($c) => hash('sha256', self::normalizeRecoveryCode((string) $c)),
                $recoveryCodes
            )),
        ])->save();
    }
}
