<?php

namespace App\Models;

use App\Features\ApiKeys\Enums\ApiKeyScope;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasOneThrough;
use Illuminate\Database\Eloquent\Relations\MorphMany;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Laravel\Sanctum\HasApiTokens;

/**
 * Canonical raw-key format: "{8-char prefix}|{40-char secret}".
 * Only the bcrypt hash (+ sha256 lookup index, hidden) is stored.
 * Legacy bare 32-char keys (old createKey) still authenticate via
 * findByRawKey's prefix/bcrypt path until revoked/rotated.
 */
class ApiKey extends Model
{
    use HasFactory, HasApiTokens;

    /** Keys minted without an explicit expiry live this long. */
    public const DEFAULT_EXPIRY_DAYS = 90;

    /** Hard ceiling: no key may live longer than this. */
    public const MAX_EXPIRY_DAYS = 365;

    protected $fillable = [
        'organizer_id',
        'name',
        'description',
        'scopes',
        'expires_at',
        'rate_limit',
        'rate_limit_period',
    ];

    protected $casts = [
        'scopes' => 'array',
        'revoked_at' => 'datetime',
        'expires_at' => 'datetime',
        'last_used_at' => 'datetime',
    ];

    protected $hidden = [
        'hashed_key',
        'key_hash_index',
    ];

    protected static function booted(): void
    {
        static::saving(function (self $key) {
            if ($key->exists && $key->isDirty('organizer_id')) {
                throw ValidationException::withMessages([
                    'organizer_id' => 'An API key cannot be reassigned to another organizer.',
                ]);
            }
            if (! $key->exists || $key->isDirty('scopes')) {
                $scopes = $key->scopes ?? [];
                if (! is_array($scopes)) {
                    throw ValidationException::withMessages(['scopes' => 'Scopes must be an array.']);
                }
                $invalid = array_diff($scopes, ApiKeyScope::availableValues());
                if ($invalid !== []) {
                    throw ValidationException::withMessages([
                        'scopes' => 'Scopes cannot be granted: '.implode(', ', $invalid),
                    ]);
                }
            }
            if (! $key->exists && $key->expires_at === null) {
                // Never-expiring keys are not mintable: default expiry.
                $key->expires_at = now()->addDays(self::DEFAULT_EXPIRY_DAYS);
            }
            if ((! $key->exists || $key->isDirty('expires_at'))
                && $key->expires_at !== null
                && \Illuminate\Support\Carbon::parse($key->expires_at)->gt(now()->addDays(self::MAX_EXPIRY_DAYS))) {
                throw ValidationException::withMessages([
                    'expires_at' => 'API keys may live at most '.self::MAX_EXPIRY_DAYS.' days.',
                ]);
            }
            if ($key->rate_limit_period !== null
                && ! in_array($key->rate_limit_period, ['minute', 'minutes', 'hour', 'hours', 'day', 'days', 'month', 'months'], true)
                && ! is_numeric($key->rate_limit_period)) {
                throw ValidationException::withMessages(['rate_limit_period' => 'Invalid rate limit period.']);
            }
        });
    }

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    /** Owning user, through the organizer (PRD step 107 belongsTo User). */
    public function user(): HasOneThrough
    {
        return $this->hasOneThrough(
            User::class, Organizer::class,
            'id', 'id', 'organizer_id', 'user_id'
        );
    }

    /** Audit trail for this key (target_type = ApiKey FQCN, as written by ApiKeyController). */
    public function auditLogs(): MorphMany
    {
        return $this->morphMany(AuditLog::class, 'target');
    }

    public static function generateKey(): string
    {
        return Str::random(8).'|'.Str::random(40);
    }

    /** @return array{0: self, 1: string} [model, raw key shown once] */
    public static function createKey(string $name, string $organizerId, array $scopes = [], ?\DateTimeInterface $expiresAt = null, ?int $rateLimit = null, ?string $rateLimitPeriod = null): array
    {
        $rawKey = self::generateKey();

        $apiKey = new self([
            'organizer_id' => $organizerId,
            'name' => $name,
            'scopes' => $scopes,
            'expires_at' => $expiresAt,
            'rate_limit' => $rateLimit,
            'rate_limit_period' => $rateLimitPeriod,
        ]);
        $apiKey->forceFill([
            'key_prefix' => explode('|', $rawKey, 2)[0],
            'hashed_key' => Hash::make($rawKey),
            'key_hash_index' => hash('sha256', $rawKey),
        ])->save();

        return [$apiKey, $rawKey];
    }

    /**
     * True only for a matching key that is also currently usable
     * (not revoked, not expired).
     */
    public function checkKey(string $rawKey): bool
    {
        return $this->isActive() && Hash::check($rawKey, $this->hashed_key);
    }

    public function hasScope(string $scope): bool
    {
        return in_array($scope, $this->scopes ?? [], true);
    }

    public function isRateLimited(int $requestCount): bool
    {
        if (! $this->rate_limit || ! $this->rate_limit_period) {
            return false;
        }

        return $requestCount > $this->rate_limit;
    }

    public function isExpired(): bool
    {
        if ($this->expires_at !== null) {
            return $this->expires_at->isPast();
        }
        // Legacy never-expiring keys (minted before the default
        // existed) still die at the maximum lifetime from creation.
        return $this->created_at !== null
            && $this->created_at->lt(now()->subDays(self::MAX_EXPIRY_DAYS));
    }

    /**
     * Owner eligibility, re-checked at use time (not just mint
     * time): demotion must kill the key. The organizer row alone
     * is not enough — an account demoted to attendee keeps its
     * (historical) organizer row. Eligible = organizer role
     * (pivot/role_id or legacy role column, mirroring how the
     * rest of the app recognises organizers) or admin, on an
     * active account that is not forced to rotate its password.
     */
    public static function ownerEligible(?Organizer $organizer): bool
    {
        $owner = $organizer?->user;
        if (! $organizer || ! $owner) {
            return false;
        }
        if (method_exists($owner, 'isActiveAccount') && ! $owner->isActiveAccount()) {
            return false;
        }
        if (! empty($owner->must_change_password)) {
            return false;
        }

        // Cheap column check first; role queries only if needed.
        return strtolower((string) $owner->role) === 'organizer'
            || $owner->hasRole('organizer')
            || $owner->hasRole('Organizer')
            || $owner->isAdmin();
    }

    public function isRevoked(): bool
    {
        return $this->revoked_at !== null;
    }

    public function isActive(): bool
    {
        return ! $this->isRevoked() && ! $this->isExpired();
    }

    public function revoke(): void
    {
        $this->forceFill(['revoked_at' => now()])->save();
    }

    /**
     * Revoke this key and issue a replacement.
     * Expiry: remaining lifetime is preserved, capped at the
     * maximum (rotating an expired key grants the original lifetime
     * from now; a legacy no-expiry key gets the default expiry).
     *
     * @return array{0: self, 1: string} [new model, raw key shown once]
     */
    public function rotate(): array
    {
        $expiresAt = null;
        if ($this->expires_at !== null) {
            $lifetime = $this->created_at && $this->expires_at->gt($this->created_at)
                ? $this->created_at->diffInSeconds($this->expires_at)
                : 90 * 86400;
            $expiresAt = now()->addSeconds(min(
                self::MAX_EXPIRY_DAYS * 86400,
                max(3600, (int) $lifetime)
            ));
        }

        [$newKey, $rawKey] = self::createKey(
            $this->name,
            (string) $this->organizer_id,
            $this->scopes ?? [],
            $expiresAt,
            $this->rate_limit,
            $this->rate_limit_period,
        );
        if ($this->description !== null) {
            $newKey->forceFill(['description' => $this->description])->save();
        }
        $this->revoke();

        return [$newKey, $rawKey];
    }

    /** Record usage, throttled to one write per minute per key. */
    public function use(?string $ipAddress = null): void
    {
        if ($this->last_used_at !== null && $this->last_used_at->gt(now()->subSeconds(60))
            && $this->last_used_ip === $ipAddress) {
            return;
        }
        self::whereKey($this->getKey())->update([
            'last_used_at' => now(),
            'last_used_ip' => $ipAddress,
        ]);
        $this->last_used_at = now();
        $this->last_used_ip = $ipAddress;
        $this->syncOriginalAttributes(['last_used_at', 'last_used_ip']);
    }

    public function scopeForOrganizer($query, $organizerId)
    {
        return $query->where('organizer_id', $organizerId);
    }

    public function scopeActive($query)
    {
        return $query->whereNull('revoked_at')
            ->where(function ($q) {
                $q->where('expires_at', '>', now())
                    // Legacy no-expiry keys: only inside max lifetime.
                    ->orWhere(function ($legacy) {
                        $legacy->whereNull('expires_at')
                            ->where('created_at', '>', now()->subDays(self::MAX_EXPIRY_DAYS));
                    });
            });
    }

    public function scopeByScope($query, string $scope)
    {
        return $query->whereJsonContains('scopes', $scope);
    }

    public static function findByRawKey(string $rawKey): ?static
    {
        $candidate = self::query()
            ->where('key_hash_index', hash('sha256', $rawKey))
            ->active()
            ->first();
        if ($candidate !== null) {
            // Index is a lookup hint only — bcrypt decides.
            return $candidate->checkKey($rawKey) ? $candidate : null;
        }

        // Legacy keys without a hash index: narrow by prefix, bcrypt-check.
        $prefix = str_contains($rawKey, '|')
            ? explode('|', $rawKey, 2)[0]
            : substr($rawKey, 0, 8);

        return self::query()
            ->where('key_prefix', $prefix)
            ->active()
            ->get()
            ->first(fn (self $key) => $key->checkKey($rawKey));
    }

    public function scopeCreatedBetween($query, $start, $end)
    {
        return $query->whereBetween('created_at', [$start, $end]);
    }
}
