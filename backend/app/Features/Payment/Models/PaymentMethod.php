<?php

namespace App\Features\Payment\Models;

use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentMethodStatus;
use App\Features\Payment\Enums\PaymentMethodType;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * A saved payment instrument. The chargeable secret (Paystack
 * authorization_code / Flutterwave card token) lives in
 * authorization_token: encrypted at rest, hidden, never logged.
 * gateway_payment_method_id is a non-secret identifier.
 * "Default" is per (user, gateway); User::getDefaultPaymentMethod()
 * resolves across gateways deterministically.
 */
class PaymentMethod extends Model
{
    use HasFactory, SoftDeletes;

    /** Audit #54/#55: max active saved methods per user. */
    public const MAX_PER_USER = 20;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'gateway',
        'type',
        'status',
        'gateway_payment_method_id',
        'authorization_token',
        'reusable',
        'paystack_customer_code',
        'flutterwave_customer_id',
        'brand',
        'last_four',
        'exp_month',
        'exp_year',
        'expires_at',
        'bank_name',
        'bank_code',
        'account_name',
        'account_number_last4',
        'billing_name',
        'billing_email',
        'billing_phone',
        'billing_address',
        'billing_city',
        'billing_country',
        'billing_zip',
        'fingerprint',
        'bin',
        'country',
        'currency',
        'card_type',
        'mandate_reference',
        'verification_status',
        'last_used_at',
        'details',
        'is_default',
    ];

    protected $casts = [
        'gateway' => PaymentGateway::class,
        'type' => PaymentMethodType::class,
        'status' => PaymentMethodStatus::class,
        'authorization_token' => 'encrypted',
        'reusable' => 'boolean',
        'is_default' => 'boolean',
        'details' => 'array',
        'exp_month' => 'integer',
        'exp_year' => 'integer',
        'expires_at' => 'datetime',
        'last_used_at' => 'datetime',
    ];

    protected $hidden = [
        // Secret-equivalent: chargeToken() falls back to it, so it
        // must never serialize (resource already withholds it).
        'gateway_payment_method_id',
        'authorization_token',
        'details',
        'paystack_customer_code',
        'flutterwave_customer_id',
        'account_number_last4',
    ];

    protected $attributes = [
        'status' => 'active',
        'reusable' => false,
        'is_default' => false,
    ];

    protected static function boot()
    {
        parent::boot();

        static::creating(function ($model) {
            if (empty($model->{$model->getKeyName()})) {
                $model->{$model->getKeyName()} = (string) Str::uuid();
            }
        });

        static::saving(function ($model) {
            $model->validateModel();
            if ($model->exists && $model->isDirty('user_id')) {
                throw ValidationException::withMessages([
                    'user_id' => 'A payment method cannot be reassigned to another user.',
                ]);
            }
            // Immutable identity fields (PRD step 108): a saved method
            // is replaced, never re-pointed at another gateway token
            // or backdated. Filling a previously-empty identifier is
            // allowed (capture completion).
            if ($model->exists && $model->isDirty('gateway_payment_method_id')
                && ! empty($model->getOriginal('gateway_payment_method_id'))) {
                throw ValidationException::withMessages([
                    'gateway_payment_method_id' => 'A payment method gateway identifier cannot be changed.',
                ]);
            }
            if ($model->exists && $model->isDirty('created_at')) {
                throw ValidationException::withMessages([
                    'created_at' => 'created_at is immutable.',
                ]);
            }
        });

        // Keep one default per (user, gateway) even on plain save();
        // setDefault() additionally locks. Partial unique index is the
        // DB-level backstop on sqlite/pgsql.
        static::saved(function ($model) {
            if ($model->is_default && ! $model->trashed()) {
                static::where('user_id', $model->user_id)
                    ->where('gateway', $model->gateway)
                    ->where('id', '!=', $model->id)
                    ->where('is_default', true)
                    ->update(['is_default' => false]);
            }
        });

        static::deleted(function ($model) {
            if ($model->isForceDeleting() || ! $model->is_default) {
                return;
            }
            // Promote the most recently used/created sibling on the
            // same gateway so deleting the default never strands the user.
            $next = static::where('user_id', $model->user_id)
                ->where('gateway', $model->gateway)
                ->where('id', '!=', $model->id)
                ->orderByDesc('last_used_at')
                ->orderByDesc('created_at')
                ->first();
            $model->forceFill(['is_default' => false])->saveQuietly();
            $next?->forceFill(['is_default' => true])->saveQuietly();
        });
    }

    protected function validateModel(): void
    {
        $errors = [];

        $gateway = $this->gateway instanceof PaymentGateway ? $this->gateway->value : $this->gateway;
        if (! in_array($gateway, array_column(PaymentGateway::cases(), 'value'), true)) {
            $errors['gateway'] = 'Unsupported payment gateway.';
        }
        $type = $this->type instanceof PaymentMethodType ? $this->type->value : $this->type;
        if (! in_array($type, array_column(PaymentMethodType::cases(), 'value'), true)) {
            $errors['type'] = 'Unsupported payment method type.';
        }
        $status = $this->status instanceof PaymentMethodStatus ? $this->status->value : ($this->status ?? 'active');
        if (! in_array($status, PaymentMethodStatus::values(), true)) {
            $errors['status'] = 'Invalid payment method status.';
        }
        if ($this->exp_month !== null && ((int) $this->exp_month < 1 || (int) $this->exp_month > 12)) {
            $errors['exp_month'] = 'Expiry month must be between 1 and 12.';
        }
        if ($this->exp_year !== null && ((int) $this->exp_year < 2000 || (int) $this->exp_year > 2100)) {
            $errors['exp_year'] = 'Expiry year is out of range.';
        }
        foreach (['last_four', 'account_number_last4'] as $field) {
            if ($this->getAttribute($field) !== null && ! preg_match('/^\d{4}$/', (string) $this->getAttribute($field))) {
                $errors[$field] = 'Must be exactly the last 4 digits; full card/account numbers are never stored.';
            }
        }
        if ($this->bin !== null && ! preg_match('/^\d{6,8}$/', (string) $this->bin)) {
            $errors['bin'] = 'BIN must be 6-8 digits.';
        }
        if (is_array($this->details) && static::containsCardSecret($this->details)) {
            $errors['details'] = 'Card numbers and CVCs must never be stored.';
        }

        if ($errors) {
            throw ValidationException::withMessages($errors);
        }
    }

    public static function containsCardSecret(array $data): bool
    {
        foreach ($data as $key => $value) {
            if (is_string($key) && preg_match('/^(cvc|cvv|card_?number|pan|cardnumber)$/i', $key)) {
                return true;
            }
            if (is_array($value) && static::containsCardSecret($value)) {
                return true;
            }
            if (is_string($value) && preg_match('/^\d{13,19}$/', preg_replace('/[\s-]/', '', $value))) {
                return true;
            }
        }

        return false;
    }

    protected static function newFactory(): \Database\Factories\PaymentMethodFactory
    {
        return \Database\Factories\PaymentMethodFactory::new();
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function scopeForUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopeForGateway($query, string $gateway)
    {
        return $query->where('gateway', $gateway);
    }

    public function scopeDefault($query)
    {
        return $query->where('is_default', true);
    }

    public function scopeActive($query)
    {
        return $query->where('status', PaymentMethodStatus::ACTIVE->value);
    }

    public function scopeReusable($query)
    {
        return $query->where('reusable', true);
    }

    public function scopeChargeable($query)
    {
        return $query->active()->reusable()
            ->where(function ($q) {
                $q->whereNotNull('authorization_token')
                    ->orWhereNotNull('gateway_payment_method_id');
            });
    }

    public function isDefault(): bool
    {
        return (bool) $this->is_default;
    }

    /** Cards are valid through the END of their expiry month. */
    public function isExpired(): bool
    {
        if ($this->expires_at) {
            return now()->greaterThan($this->expires_at);
        }
        if (! $this->exp_month || ! $this->exp_year) {
            return false;
        }

        return now()->greaterThan(
            Carbon::create((int) $this->exp_year, (int) $this->exp_month, 1)->endOfMonth()
        );
    }

    public function isChargeable(): bool
    {
        return ! $this->trashed()
            && $this->status === PaymentMethodStatus::ACTIVE
            && (bool) $this->reusable
            && ! $this->isExpired()
            && $this->chargeToken() !== null;
    }

    /** The chargeable secret. Never log or serialize this. */
    public function chargeToken(): ?string
    {
        $token = $this->authorization_token ?: $this->gateway_payment_method_id;

        return $token !== null && $token !== '' ? $token : null;
    }

    public function displayLabel(): string
    {
        $brand = $this->brand ? Str::title($this->brand) : Str::title(str_replace('_', ' ', $this->type?->value ?? 'card'));
        if ($this->last_four) {
            return "{$brand} •••• {$this->last_four}";
        }
        if ($this->bank_name) {
            return $this->account_number_last4
                ? "{$this->bank_name} •••• {$this->account_number_last4}"
                : $this->bank_name;
        }

        return $brand;
    }

    /**
     * Per-gateway default switch, autocommit (DB::transaction +
     * lockForUpdate aborts SQLSTATE 25P02 on the Neon pooler).
     * Order matters: clear siblings first (the partial
     * one-default-per-gateway unique index forbids two defaults),
     * then claim this row, then point the user at it. Every step
     * is idempotent, so a crash mid-sequence is healed by simply
     * repeating set-default; the worst intermediate state is "no
     * default for this gateway", never two.
     */
    public function setDefault(): static
    {
        \App\Support\AbortedConnectionGuard::clear('payment_method.set_default', (string) $this->user_id);
        static::where('user_id', $this->user_id)
            ->where('gateway', $this->gateway)
            ->whereKeyNot($this->id)
            ->where('is_default', true)
            ->update(['is_default' => false]);
        $this->forceFill(['is_default' => true])->save();
        $this->user?->forceFill([
            'default_payment_method_id' => $this->id,
            'default_payment_gateway' => $this->gateway->value,
        ])->saveQuietly();

        return $this;
    }

    public function getProviderCustomerReference(): ?string
    {
        return match ($this->gateway) {
            PaymentGateway::PAYSTACK => $this->paystack_customer_code,
            PaymentGateway::FLUTTERWAVE => $this->flutterwave_customer_id,
            default => null,
        };
    }
}
