<?php

namespace App\Features\PushNotifications\Models;

use App\Models\User;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\Validator;

class PushNotificationDevice extends Model
{
    use HasFactory, HasUuids, SoftDeletes;

    protected $keyType = 'string';

    protected $fillable = [
        'user_id',
        'token',
        'token_hash',
        'token_encrypted',
        'device_secret',
        'provider',
        'device_type',
        'offline_enabled',
        'last_sync_at',
        'device_name',
        'model',
        'app_version',
        'os_version',
        'locale',
        'timezone',
        'last_error',
        'error_count',
        'last_used_at',
    ];

    /** Never serialize credential material (token/hash/encrypted/secret). */
    protected $hidden = [
        'token',
        'token_hash',
        'token_encrypted',
        'device_secret',
    ];

    private ?string $plaintext_token = null;

    protected $casts = [
        'device_type' => 'string',
        'offline_enabled' => 'boolean',
        'last_sync_at' => 'datetime',
        'last_used_at' => 'datetime',
        'error_count' => 'integer',
    ];

    public static function newFactory()
    {
        return \Database\Factories\PushNotificationDeviceFactory::new();
    }

    /**
     * Validation rules for registration input (PRD step 105).
     * Token uniqueness is enforced on token_hash among live rows in
     * booted() (stronger than per-user: a device token belongs to
     * exactly one account at a time); the raw token is never stored.
     */
    public static function validationRules(): array
    {
        return [
            'user_id' => ['required', 'string', 'exists:users,id'],
            'token' => ['required', 'string', 'min:8', 'max:4096'],
            'offline_enabled' => ['required', 'boolean'],
            'provider' => ['nullable', 'string', 'in:fcm,apns,offline'],
            'device_type' => ['nullable', 'string', 'in:web,ios,android'],
            'last_sync_at' => ['nullable', 'date'],
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function scopeForUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopeActive($query)
    {
        return $query->whereNull('deleted_at');
    }

    public function scopeByTokenHash($query, string $hash)
    {
        return $query->where('token_hash', $hash);
    }

    public function lastSyncedMinutesAgo(): ?int
    {
        if ($this->last_sync_at === null) {
            return null;
        }

        // Positive when the last sync was in the past. Carbon 3
        // diffInMinutes is signed (now->diffInMinutes($past) < 0), so
        // diff from the sync time towards now.
        return (int) $this->last_sync_at->diffInMinutes(now());
    }

    public function markSynced(): void
    {
        $this->update(['last_sync_at' => now(), 'last_used_at' => now()]);
    }

    public function isStale(int $minutes = 60): bool
    {
        $ago = $this->lastSyncedMinutesAgo();

        return $ago === null || $ago > $minutes;
    }

    public function markAsUsed(): void
    {
        $this->update(['last_used_at' => now()]);
    }

    public function recordError(string $error): void
    {
        // Atomic increment: concurrent send failures must not lose counts.
        $this->increment('error_count', 1, ['last_error' => $error]);
    }

    public function generateDeviceSecret(): string
    {
        $secret = bin2hex(random_bytes(32));
        $this->update(['device_secret' => hash('sha256', $secret)]);
        return $secret;
    }

    public function verifyDeviceSecret(string $secret): bool
    {
        if (empty($this->device_secret)) {
            return false;
        }

        return hash_equals($this->device_secret, hash('sha256', $secret));
    }

    public function getDecryptedToken(): string
    {
        if (!empty($this->token_encrypted)) {
            return Crypt::decryptString($this->token_encrypted);
        }

        throw new \RuntimeException('Device token is not encrypted.');
    }

    public function setTokenAttribute($value): void
    {
        if ($value === null || $value === '') {
            $this->plaintext_token = null;
            $this->attributes['token_hash'] = null;
            $this->attributes['token_encrypted'] = null;

            return;
        }
        $this->plaintext_token = $value;
        $this->attributes['token_hash'] = hash('sha256', $value);
        $this->attributes['token_encrypted'] = Crypt::encryptString($value);
    }

    public function getTokenAttribute($value)
    {
        return $this->plaintext_token ?? $value;
    }

    protected static function booted(): void
    {
        static::saving(function ($model) {
            // Reject non-boolean offline_enabled instead of letting
            // the boolean cast launder e.g. the string 'false' to true.
            $raw = $model->getAttributes()['offline_enabled'] ?? null;
            if ($raw !== null && ! is_bool($raw) && ! in_array($raw, [0, 1, '0', '1'], true)) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'offline_enabled' => ['The offline enabled field must be true or false.'],
                ]);
            }
        });

        static::creating(function ($model) {
            if (empty($model->token_hash) && !empty($model->plaintext_token)) {
                $model->token_hash = hash('sha256', $model->plaintext_token);
            }

            if (empty($model->token_encrypted) && !empty($model->plaintext_token)) {
                $model->token_encrypted = Crypt::encryptString($model->plaintext_token);
            }

            Validator::validate([
                'token_hash' => $model->token_hash,
                'user_id' => $model->user_id,
            ], [
                // Unique among live rows only. A soft-deleted row with the
                // same token must not block re-registration: the service
                // restores/reassigns that row instead of creating a new
                // one (the DB unique index still guards true duplicates).
                'token_hash' => [
                    'required', 'string', 'size:64',
                    \Illuminate\Validation\Rule::unique('push_notification_devices', 'token_hash')
                        ->whereNull('deleted_at'),
                ],
                'user_id' => ['required', 'string', 'exists:users,id'],
            ]);
        });

        static::updating(function ($model) {
            if ($model->isDirty('created_at')) {
                throw new \RuntimeException('created_at is immutable and cannot be changed.');
            }

            if ($model->isDirty('token')) {
                $model->token_hash = hash('sha256', $model->token);
                $model->token_encrypted = Crypt::encryptString($model->token);
            }
        });
    }
}
