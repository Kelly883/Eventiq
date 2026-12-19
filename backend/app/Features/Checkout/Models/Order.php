<?php

namespace App\Features\Checkout\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Str;

class Order extends Model
{
    use HasFactory;

    /**
     * Orders use UUID primary keys.
     */
    public $incrementing = false;

    /**
     * The primary key is a UUID string, not an auto-increment integer.
     */
    protected $keyType = 'string';

    /**
     * Boot the model to auto-generate UUIDs for new records.
     */
    protected static function boot(): void
    {
        parent::boot();

        static::creating(function (Order $order) {
            if (empty($order->{$order->getKeyName()})) {
                $order->{$order->getKeyName()} = (string) Str::uuid();
            }
        });

        // State-machine backstop: terminal money states cannot be
        // resurrected by any path (webhook redelivery, expiry job,
        // saved-method finalize, reconciliation, callback). Refunded /
        // chargeback orders never leave that state; completed orders may
        // only move to a refund state; partially-refunded only to full
        // refund/chargeback. The illegal status change is reverted (other
        // attributes in the same save still apply) and logged, rather
        // than throwing into a webhook handler that must ack.
        static::updating(function (Order $order) {
            if (! $order->isDirty('status')) {
                return;
            }
            $from = (string) $order->getOriginal('status');
            $to = (string) $order->status;
            $allowed = match ($from) {
                'refunded', 'chargeback' => [],
                'completed' => ['refunded', 'partially_refunded', 'chargeback'],
                'partially_refunded' => ['refunded', 'chargeback'],
                default => null, // unrestricted (incl. late-payment revival)
            };
            if ($allowed !== null && ! in_array($to, $allowed, true)) {
                \Illuminate\Support\Facades\Log::warning('Order: blocked illegal status transition', [
                    'order_id' => $order->id, 'from' => $from, 'to' => $to,
                ]);
                $order->status = $from;
            }
        });

        // Order-confirmation inbox row on the transition into
        // completed, whichever path completed it (webhook, callback,
        // saved-method, reconciliation). Deduped per order; the
        // confirmation email is gated separately in
        // SendPaymentConfirmationJob (email_ticket_updates).
        static::updated(function (Order $order) {
            if ($order->wasChanged('status')
                && $order->status === 'completed'
                && $order->getOriginal('status') !== 'completed'
                && $order->user_id) {
                $eventTitle = $order->event?->title;
                app(\App\Features\Notifications\Services\InboxNotificationService::class)->notify(
                    (string) $order->user_id,
                    'order_confirmation',
                    'Order confirmed',
                    $eventTitle ? "Your order for {$eventTitle} is confirmed." : 'Your order is confirmed.',
                    ['order_id' => $order->id, 'event_id' => $order->event_id, 'event_title' => $eventTitle, 'url' => '/my-tickets'],
                    dedupeKey: 'order_confirmation:' . $order->id,
                    category: 'ticket_updates',
                );
            }
        });
    }

    /** Statuses from which no payment event may revive the order. */
    public const TERMINAL_STATUSES = ['refunded', 'chargeback'];

    public function isTerminal(): bool
    {
        return in_array($this->status, self::TERMINAL_STATUSES, true);
    }

    protected $fillable = [
        'user_id',
        'event_id',
        'status',
        'total_amount',
        'currency',
        'payment_gateway',
        'payment_intent_id',
        'gateway_transaction_id',
        'device_id',
        'ip_address',
        'subtotal',
        'tax_amount',
        'discount_amount',
        'coupon_code',
        'billing_name',
        'billing_email',
        'billing_phone',
        'failure_reason',
        'idempotency_key',
        'save_payment_method',
    ];

    protected $casts = [
        'total_amount' => 'decimal:2',
        'subtotal' => 'decimal:2',
        'tax_amount' => 'decimal:2',
        'discount_amount' => 'decimal:2',
        'save_payment_method' => 'boolean',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(\App\Models\User::class);
    }

    public function event(): BelongsTo
    {
        return $this->belongsTo(\App\Models\Event::class);
    }

    public function items(): HasMany
    {
        return $this->hasMany(OrderItem::class);
    }

    public function payments(): HasMany
    {
        return $this->hasMany(Payment::class);
    }

    public function tickets(): HasMany
    {
        return $this->hasMany(Ticket::class);
    }

    public function refundRequests(): HasMany
    {
        return $this->hasMany(\App\Features\Refunds\Models\RefundRequest::class);
    }

    public function fraudEvents(): HasMany
    {
        return $this->hasMany(\App\Features\Fraud\Models\FraudEvent::class, 'order_id');
    }

    public function getFormattedTotal(): string
    {
        $amount = (float) ($this->total_amount ?? 0);
        $currency = strtoupper($this->currency ?? 'NGN');

        return match ($currency) {
            'NGN' => '₦' . number_format($amount, 2),
            'USD' => '$' . number_format($amount, 2),
            'EUR' => '€' . number_format($amount, 2),
            'GBP' => '£' . number_format($amount, 2),
            'GHS' => '₵' . number_format($amount, 2),
            'KES' => 'KSh' . number_format($amount, 2),
            'ZAR' => 'R' . number_format($amount, 2),
            default => $currency . ' ' . number_format($amount, 2),
        };
    }

    public function canBeRefunded(): bool
    {
        return $this->status === 'completed';
    }

    public function scopeForUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopePendingOlderThan($query, string $datetime)
    {
        return $query->where('status', 'pending')
            ->where('created_at', '<', $datetime);
    }

    public function isExpired(): bool
    {
        return $this->status === 'expired';
    }

    public function canExpire(): bool
    {
        return $this->status === 'pending';
    }
}
