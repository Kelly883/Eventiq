<?php

namespace App\Models;

use App\Features\ApiKeys\Enums\WebhookEvent;
use App\Features\ApiKeys\Enums\WebhookStatus;
use App\Features\ApiKeys\Services\WebhookDispatcher;
use App\Features\ApiKeys\Services\WebhookHttpClient;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\Relations\HasOneThrough;
use Illuminate\Database\Eloquent\Relations\MorphMany;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Developer webhook subscription. Owned by an Organizer (same as ApiKey).
 * Secret is encrypted at rest, hidden from serialization, and returned
 * exactly once on create/rotate. Soft-deleted so delivery history survives.
 */
class Webhook extends Model
{
    use HasFactory, HasUuids, SoftDeletes;

    protected $fillable = [
        'organizer_id',
        'url',
        'description',
        'subscribed_events',
        'status',
        'timeout_seconds',
        'retry_policy',
    ];

    protected $casts = [
        'subscribed_events' => 'array',
        'retry_policy' => 'array',
        'secret' => 'encrypted',
        'last_failure_at' => 'datetime',
        'last_success_at' => 'datetime',
        'failure_count' => 'integer',
        'timeout_seconds' => 'integer',
    ];

    protected $hidden = [
        'secret',
    ];

    protected static function booted(): void
    {
        static::creating(function (self $webhook) {
            if (empty($webhook->getAttributes()['secret'] ?? null)) {
                $webhook->secret = self::generateSecret();
            }
            $webhook->status ??= WebhookStatus::Active->value;
        });

        static::saving(function (self $webhook) {
            if ($webhook->exists && $webhook->isDirty('organizer_id')) {
                throw ValidationException::withMessages([
                    'organizer_id' => 'A webhook cannot be reassigned to another organizer.',
                ]);
            }
            if (! $webhook->exists || $webhook->isDirty('status')) {
                if (! in_array($webhook->status, WebhookStatus::values(), true)) {
                    throw ValidationException::withMessages(['status' => 'Invalid webhook status.']);
                }
            }
            if (! $webhook->exists || $webhook->isDirty('subscribed_events')) {
                $events = $webhook->subscribed_events ?? [];
                if (! is_array($events) || $events === []
                    || array_diff($events, WebhookEvent::values()) !== []) {
                    throw ValidationException::withMessages([
                        'subscribed_events' => 'Subscribed events must be a non-empty subset of: '
                            .implode(', ', WebhookEvent::values()),
                    ]);
                }
            }
            if (! $webhook->exists || $webhook->isDirty('url')) {
                $check = app(WebhookHttpClient::class)->validateUrl((string) $webhook->url, resolveDns: false);
                if (! $check['ok']) {
                    throw ValidationException::withMessages(['url' => $check['error']]);
                }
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

    /** Audit trail for this webhook (target_type = Webhook FQCN). */
    public function auditLogs(): MorphMany
    {
        return $this->morphMany(AuditLog::class, 'target');
    }

    public function deliveryLogs(): HasMany
    {
        return $this->hasMany(WebhookDeliveryLog::class);
    }

    public function latestDelivery(): HasOne
    {
        // latestOfMany() aggregates MAX(id) as tiebreak, which does not
        // exist for uuid keys on Postgres (42883). A correlated
        // subquery picks the newest row per webhook on both engines,
        // lazy and eager alike.
        return $this->hasOne(WebhookDeliveryLog::class)
            ->whereRaw(
                'webhook_delivery_logs.id = ('
                .'select l2.id from webhook_delivery_logs l2 '
                .'where l2.webhook_id = webhook_delivery_logs.webhook_id '
                .'order by l2.created_at desc, l2.id desc limit 1)'
            );
    }

    public function failedDeliveries(): HasMany
    {
        return $this->deliveryLogs()->whereIn('status', ['failed', 'error']);
    }

    public function successRate(): ?float
    {
        $total = $this->deliveryLogs()->whereIn('status', ['success', 'failed', 'error'])->count();
        if ($total === 0) {
            return null;
        }

        return round($this->deliveryLogs()->where('status', 'success')->count() / $total, 4);
    }

    public static function generateSecret(): string
    {
        return 'whsec_'.Str::random(48);
    }

    /** Rotate the signing secret; returns the new secret (shown once). */
    public function rotateSecret(): string
    {
        $secret = self::generateSecret();
        $this->forceFill(['secret' => $secret])->save();

        return $secret;
    }

    /**
     * Verify an Eventiq signature header value ("sha256=<hmac>") over
     * "{timestamp}.{body}". Bare hex (legacy) is also accepted.
     */
    public function isValidSignature(string $payload, string $signature, ?int $timestamp = null): bool
    {
        $provided = str_starts_with($signature, 'sha256=') ? substr($signature, 7) : $signature;
        $signed = $timestamp !== null ? $timestamp.'.'.$payload : $payload;

        return hash_equals(hash_hmac('sha256', $signed, (string) $this->secret), $provided);
    }

    public function hasSubscribed(string $event): bool
    {
        return in_array($event, $this->subscribed_events ?? [], true);
    }

    public static function validateUrl(string $url): bool
    {
        return app(WebhookHttpClient::class)->validateUrl($url)['ok'];
    }

    /** True for HTTP responses that represent a delivery failure. */
    public function isHttpError(int $statusCode): bool
    {
        return $statusCode >= 400;
    }

    public function shouldRetry(int $statusCode, int $currentAttempt = 1): bool
    {
        $policy = $this->retry_policy ?? [];
        $retryable = $policy['retryable_status_codes'] ?? [408, 429, 500, 502, 503, 504];
        $maxAttempts = $policy['max_attempts'] ?? config('webhooks.max_attempts', 5);

        return $currentAttempt < $maxAttempts && in_array($statusCode, $retryable, true);
    }

    public function recordSuccess(): void
    {
        $this->forceFill([
            'status' => $this->status === WebhookStatus::Disabled->value ? $this->status : WebhookStatus::Active->value,
            'failure_count' => 0,
            'last_success_at' => now(),
            'last_failure_at' => null,
        ])->save();
    }

    public function recordFailure(string $errorMessage): void
    {
        $newCount = $this->failure_count + 1;
        $maxFailures = ($this->retry_policy ?? [])['max_failures'] ?? 10;
        $wasActive = $this->status === WebhookStatus::Active->value;
        $disabling = $wasActive && $newCount >= $maxFailures;

        $this->forceFill([
            'failure_count' => $newCount,
            'last_failure_at' => now(),
            'status' => $newCount >= $maxFailures ? WebhookStatus::Failed->value : $this->status,
        ])->save();

        // PRD 277: auto-disable must not be silent — audit it and
        // notify the organizer (once, on the transition only).
        if ($disabling) {
            try {
                AuditLog::create([
                    'user_id' => $this->organizer?->user_id,
                    'action' => 'webhook_auto_disabled',
                    'target_type' => self::class,
                    'target_id' => $this->id,
                    'target_name' => $this->url,
                    'status' => 'failure',
                    'source' => 'webhook_delivery',
                    'compliance_classification' => 'internal',
                    'retention_date' => now()->addYears(7),
                    'metadata' => ['failure_count' => $newCount, 'error' => $errorMessage],
                ]);
            } catch (\Throwable) {
                // Audit must never break delivery bookkeeping.
            }
            app(\App\Features\Notifications\Services\InboxNotificationService::class)->notify(
                $this->organizer?->user_id !== null ? (string) $this->organizer->user_id : null,
                'webhook_disabled',
                'Webhook disabled after repeated failures',
                "Your webhook {$this->url} was disabled after {$newCount} consecutive delivery failures. Fix the endpoint, then re-enable it in the developer portal.",
                ['url' => '/developer'],
                'webhook_disabled:'.$this->id.':'.$newCount,
                'general',
                false,
            );
        }
    }

    public function scopeForOrganizer($query, $organizerId)
    {
        return $query->where('organizer_id', $organizerId);
    }

    public function scopeActive($query)
    {
        return $query->where('status', WebhookStatus::Active->value);
    }

    public function scopeByEvent($query, string $event)
    {
        // Filter in PHP: whereJsonContains is not portable to PG `json` columns.
        $ids = (clone $query)->pluck('id', 'subscribed_events');

        return $query->whereIn('id', collect($ids)->filter(
            fn ($events) => in_array($event, is_string($events) ? (json_decode($events, true) ?? []) : ($events ?? []), true)
        )->values());
    }

    public function scopeByStatus($query, string $status)
    {
        return $query->where('status', $status);
    }

    public function scopeCreatedBetween($query, $start, $end)
    {
        return $query->whereBetween('created_at', [$start, $end]);
    }

    /** Synchronous test ping through the SSRF-safe client; writes a log row. */
    public function testEndpoint(array $payload = []): array
    {
        return app(WebhookDispatcher::class)->test($this);
    }
}
