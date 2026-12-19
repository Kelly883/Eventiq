<?php

namespace App\Models;

use App\Features\ApiKeys\Enums\DeliveryStatus;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class WebhookDeliveryLog extends Model
{
    use HasFactory;

    public $incrementing = false;
    protected $keyType = 'string';
    public $timestamps = false;

    protected $fillable = [
        'webhook_id', 'event_id', 'event', 'attempt_number', 'payload',
        'status', 'response_code', 'response_body', 'error_message',
        'duration_ms', 'created_at',
    ];

    protected $casts = [
        'payload' => 'array',
        'created_at' => 'datetime',
        'attempt_number' => 'integer',
        'response_code' => 'integer',
        'duration_ms' => 'integer',
    ];

    protected $attributes = ['attempt_number' => 1, 'status' => 'pending', 'duration_ms' => 0];

    protected static function booted(): void
    {
        static::creating(function (self $log) {
            if (empty($log->id)) {
                $log->id = (string) Str::uuid();
            }
            $log->created_at ??= now();
            $log->event_id = \App\Support\IdGuard::uuidFor($log->event_id ?? (string) Str::uuid());
        });
        static::saving(function (self $log) {
            if (! in_array($log->status, DeliveryStatus::values(), true)) {
                throw ValidationException::withMessages(['status' => 'Invalid delivery status.']);
            }
            $cap = (int) config('webhooks.response_body_cap_bytes', 8192);
            if (is_string($log->response_body) && strlen($log->response_body) > $cap) {
                $log->response_body = substr($log->response_body, 0, $cap);
            }
            if (is_string($log->error_message) && strlen($log->error_message) > 2000) {
                $log->error_message = substr($log->error_message, 0, 2000);
            }
            $payloadCap = (int) config('webhooks.payload_cap_bytes', 65536);
            if ($log->payload !== null && strlen(json_encode($log->payload)) > $payloadCap) {
                $log->payload = ['truncated' => true];
            }
        });
    }

    public function webhook(): BelongsTo
    {
        return $this->belongsTo(Webhook::class)->withTrashed();
    }

    public function scopeWithWebhook($query)
    {
        return $query->with('webhook:id,url,status,failure_count,last_success_at,last_failure_at,retry_policy,timeout_seconds');
    }

    public function scopeByWebhook($query, string $webhookId)
    {
        return $query->where('webhook_id', $webhookId);
    }

    public function scopeByStatus($query, string $status)
    {
        return $query->where('status', $status);
    }

    public function scopeFailed($query)
    {
        return $query->whereIn('status', ['failed', 'error']);
    }

    public function scopeByAttempt($query, int $attemptNumber)
    {
        return $query->where('attempt_number', $attemptNumber);
    }

    public function scopeLatestAttempt($query)
    {
        return $query->orderByDesc('attempt_number');
    }

    public function scopeByEvent($query, string $event)
    {
        return $query->where('event', $event);
    }

    public function scopeGroupedByEvent($query)
    {
        // Single-quoted literals: double quotes are identifiers on Postgres.
        return $query->selectRaw(
            "event, COUNT(*) as total, ".
            "SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_count, ".
            "SUM(CASE WHEN status IN ('failed', 'error') THEN 1 ELSE 0 END) as failure_count, ".
            'AVG(duration_ms) as avg_duration_ms'
        )->groupBy('event');
    }

    public function isFinalAttempt(): bool
    {
        $maxAttempts = $this->webhook?->retry_policy['max_attempts']
            ?? config('webhooks.max_attempts', 5);

        return $this->attempt_number >= $maxAttempts;
    }
}
