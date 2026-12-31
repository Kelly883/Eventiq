<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Session extends Model
{
    use HasUuids;

    const CREATED_AT = 'createdAt';
    const UPDATED_AT = null;

    protected $table = 'sessions';

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'id',
        'userId',
        'token',
        'expiresAt',
        'createdAt',
        'revokedAt',
        'lastActivityAt',
        'rememberMe',
        'ip_address',
        'user_agent',
        'device_name',
        'credential_validated_at',
    ];

    protected $casts = [
        'expiresAt' => 'datetime',
        'createdAt' => 'datetime',
        'revokedAt' => 'datetime',
        'lastActivityAt' => 'datetime',
        'rememberMe' => 'boolean',
        'credential_validated_at' => 'datetime',
    ];

    protected $hidden = [
        'token',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class, 'userId');
    }

    public function scopeActive($query)
    {
        return $query->whereNull('revokedAt')->where('expiresAt', '>', now());
    }

    /**
     * Determine whether the session has been idle too long.
     * Uses SESSION_IDLE_TIMEOUT_MINUTES from config, default 30 minutes.
     */
    public function isIdleExpired(): bool
    {
        $idleTimeoutMinutes = $this->rememberMe
            ? (int) config('sanctum.remember_idle_timeout', 10080)
            : (int) config('sanctum.idle_timeout', 30);
        if ($idleTimeoutMinutes <= 0) {
            return false; // idle timeout disabled
        }

        $lastActivity = $this->lastActivityAt ?? $this->createdAt;
        if (!$lastActivity) {
            return false; // no activity recorded — don't punish legacy sessions
        }

        return $lastActivity->copy()->addMinutes($idleTimeoutMinutes)->isPast();
    }

    /**
     * Determine whether the session is valid (not revoked, not expired, not idle).
     */
    public function isValid(): bool
    {
        return $this->revokedAt === null
            && $this->expiresAt !== null
            && $this->expiresAt->isFuture()
            && !$this->isIdleExpired();
    }

    /**
     * True when the user's password was changed after this session
     * was created AND after this session last validated the current
     * credential. A session that itself performs a password change
     * stamps credential_validated_at with the new
     * password_changed_at, so it stays valid WITHOUT moving
     * createdAt — createdAt anchors the absolute-lifetime cap in
     * recordActivity() and must never be refreshed (2026-12-30).
     * Legacy sessions (null stamp) fall back to createdAt.
     */
    public function isCredentialStale($user): bool
    {
        if (! $user || empty($user->password_changed_at)) {
            return false;
        }
        $effective = $this->createdAt;
        if ($this->credential_validated_at
            && (! $effective || $this->credential_validated_at->gt($effective))) {
            $effective = $this->credential_validated_at;
        }

        return $effective !== null && $effective->lt($user->password_changed_at);
    }

    /**
     * Record that this session was just used for an authenticated request.
     * Updates lastActivityAt and extends expiresAt (sliding expiration).
     */
    public function recordActivity(): void
    {
        $this->lastActivityAt = now();
        // Optional: extend the absolute expiration on activity (sliding window)
        $maxLifetime = $this->rememberMe
            ? (int) config('sanctum.remember_expiration', 43200)
            : (int) config('sanctum.expiration', 10080);
        $idleMinutes = $this->rememberMe
            ? (int) config('sanctum.remember_idle_timeout', 10080)
            : (int) config('sanctum.idle_timeout', 30);
        $this->expiresAt = min(
            $this->expiresAt->copy()->addMinutes($idleMinutes),
            $this->createdAt->copy()->addMinutes($maxLifetime)
        );
        $this->saveQuietly();
    }

    /**
     * Mark the session as revoked (logged out).
     */
    public function revoke(): void
    {
        $this->revokedAt = now();
        $this->saveQuietly();
    }

    public function isActive(): bool
    {
        return $this->isValid();
    }
}