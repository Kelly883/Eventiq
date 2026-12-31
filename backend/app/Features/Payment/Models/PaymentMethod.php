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

    /**
     * Audit #54/#55 residual: the cap was check-then-act, so two
     * concurrent adds at MAX-1 both passed the count and both
     * inserted (and the unique-race winner branch restored a
     * trashed row with no cap check at all). Creation and restore
     * are now single conditional statements — INSERT ... SELECT /
     * UPDATE ... WHERE (active count) < MAX — which are atomic
     * under autocommit on the Neon pooler (no multi-statement
     * transaction) and on SQLite/MySQL. The derived-table count
     * avoids MySQL's same-table UPDATE restriction (error 1093).
     * Returns null when the cap is reached; a unique-index race
     * still throws QueryException for the caller to adopt the
     * winner. Model events do not fire: callers must not rely on
     * the saved() default-clearing hook here (is_default is set
     * afterwards via setDefault(), or only for a first method).
     */
    public static function createWithinCap(array $attributes): ?static
    {
        $method = new static;
        $method->forceFill($attributes);
        $method->validateModel();
        if (empty($method->id)) {
            $method->id = (string) Str::uuid();
        }
        $now = now();
        $method->forceFill([
            'created_at' => $now,
            'updated_at' => $now,
            'deleted_at' => null,
        ]);

        $raw = $method->getAttributes();
        $columns = array_keys($raw);
        $placeholders = implode(', ', array_map(
            // Column names are model attribute keys (safe identifiers);
            // unquoted aliases parse on Postgres, SQLite and MySQL.
            fn ($column) => '? as '.$column,
            $columns
        ));

        $inserted = \Illuminate\Support\Facades\DB::table('payment_methods')
            ->insertUsing($columns, \Illuminate\Support\Facades\DB::query()
                ->selectRaw($placeholders, array_values($raw))
                ->whereRaw(
                    '(SELECT COUNT(*) FROM (SELECT 1 FROM payment_methods '
                    .'WHERE user_id = ? AND deleted_at IS NULL) pm_active) < ?',
                    [$method->user_id, self::MAX_PER_USER]
                ));

        if ($inserted !== 1) {
            return null;
        }

        $method->exists = true;
        $method->syncOriginal();
        static::pruneTrashedForUser((string) $method->user_id);

        return $method->fresh() ?? $method;
    }

    /**
     * Restore a trashed method only while the active cap allows
     * it, in one conditional UPDATE. True when the row is active
     * afterwards (restored here or by a concurrent re-add);
     * false when the cap blocks the restore.
     */
    public function restoreWithinCap(): bool
    {
        if (! $this->trashed()) {
            return true;
        }

        $now = now();
        $restored = \Illuminate\Support\Facades\DB::table('payment_methods')
            ->where('id', $this->id)
            ->whereNotNull('deleted_at')
            ->whereRaw(
                '(SELECT COUNT(*) FROM (SELECT 1 FROM payment_methods '
                .'WHERE user_id = ? AND deleted_at IS NULL) pm_active) < ?',
                [$this->user_id, self::MAX_PER_USER]
            )
            ->update(['deleted_at' => null, 'updated_at' => $now]);

        $this->refresh();

        return $restored === 1 || ! $this->trashed();
    }

    /**
     * Bound trashed-row accumulation (audit #54/#55): deleting
     * frees an active slot, so create/delete cycles with distinct
     * tokens otherwise grow soft-deleted rows (with encrypted
     * authorization tokens) without limit. Keep the newest
     * MAX_PER_USER trashed rows per user — enough for the
     * re-add/restore and capture-replay guards — and hard-delete
     * older ones in bounded batches. FKs referencing
     * payment_methods are ON DELETE SET NULL.
     */
    public static function pruneTrashedForUser(string $userId): void
    {
        $staleIds = static::onlyTrashed()
            ->where('user_id', $userId)
            ->orderByDesc('deleted_at')
            ->orderByDesc('id')
            ->offset(self::MAX_PER_USER)
            ->limit(500)
            ->pluck('id');

        if ($staleIds->isNotEmpty()) {
            \Illuminate\Support\Facades\DB::table('payment_methods')
                ->whereIn('id', $staleIds->all())
                ->whereNotNull('deleted_at')
                ->delete();
        }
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
