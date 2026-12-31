<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasManyThrough;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\SoftDeletes;

class Organizer extends Model
{
    use HasFactory, SoftDeletes;

    const DELETED_AT = 'deletedAt';

    protected $fillable = [
        'user_id',
        'userId',
        'displayName',
        'bio',
        'avatarUrl',
        'email',
        'phone',
        'website',
        'socialLinks',
        'brandingColors',
        'timezone',
        'currency',
        'country',
        'verificationStatus',
        'paymentDefault',
        'commissionRate',
        'isPublic',
        'emailPublic',
        'phonePublic',
        'hideSocialLinks',
        'hideBrandingColors',
        'notificationPreferences',
        'totalEventsCreated',
        'totalTicketsSold',
        'paystack_subaccount_code',
        'paystack_business_name',
        'paystack_recipient_code',
        'paystack_connect_status',
        'paystack_connected_at',
        'flutterwave_subaccount_id',
        'flutterwave_business_reference',
        'flutterwave_connect_status',
        'flutterwave_connected_at',
        'fraud_hold',
        'fraud_hold_reason',
        'fraud_hold_at',
        'fraud_hold_by',
        'phone_verified_at',
        'bank_verified_at',
        'bank_verification_gateway',
        'bank_code',
        'bank_account_last4',
        'bank_account_name',
        'verified_at',
        'verification_method',
        'first_publish_approved_at',
        'payout_method_ever_added_at',
        'verification_tier', 'kyc_status', 'identity_type', 'identity_last4',
        'identity_hash', 'identity_provider', 'identity_reference',
        'identity_verified_at', 'identity_expires_at', 'kyb_status',
        'business_name', 'business_type', 'cac_last4', 'cac_hash',
        'tin_last4', 'tin_hash', 'kyb_provider', 'kyb_reference',
        'kyb_verified_at', 'kyb_expires_at', 'aml_status',
        'aml_risk_level', 'aml_screened_at', 'aml_expires_at',
    ];

    protected $casts = [
        'socialLinks' => 'array',
        'brandingColors' => 'array',
        'notificationPreferences' => 'array',
        'isPublic' => 'boolean',
        'emailPublic' => 'boolean',
        'phonePublic' => 'boolean',
        'hideSocialLinks' => 'boolean',
        'hideBrandingColors' => 'boolean',
        'totalEventsCreated' => 'integer',
        'totalTicketsSold' => 'integer',
        'commissionRate' => 'decimal:2',
        'deletedAt' => 'datetime',
        'paystack_connected_at' => 'datetime',
        'flutterwave_connected_at' => 'datetime',
        'fraud_hold' => 'boolean',
        'fraud_hold_at' => 'datetime',
        'phone_verified_at' => 'datetime',
        'bank_verified_at' => 'datetime',
        'verified_at' => 'datetime',
        'first_publish_approved_at' => 'datetime',
        'payout_method_ever_added_at' => 'datetime',
        'verification_tier' => 'integer',
        'identity_verified_at' => 'datetime',
        'identity_expires_at' => 'datetime',
        'kyb_verified_at' => 'datetime',
        'kyb_expires_at' => 'datetime',
        'aml_screened_at' => 'datetime',
        'aml_expires_at' => 'datetime',
    ];

    // Payout destination codes never serialize on the raw model;
    // OrganizerPaymentSettingsResource exposes them deliberately to
    // the owning organizer only.
    protected $hidden = [
        'paystack_subaccount_code',
        'paystack_recipient_code',
        'flutterwave_subaccount_id',
        'flutterwave_business_reference',
        // Fraud-hold internals never serialize on the raw model;
        // admin surfaces expose them deliberately.
        'fraud_hold',
        'fraud_hold_reason',
        'fraud_hold_at',
        'fraud_hold_by',
        // Verification internals (masked bank details included) never
        // serialize on the raw model; the verification status endpoint
        // and admin organizer list expose them deliberately.
        'bank_verification_gateway',
        'bank_code',
        'bank_account_last4',
        'bank_account_name',
        'verification_method',
        'payout_method_ever_added_at',
        // KYC/KYB hashes + provider refs never serialize raw; the
        // verification payload/admin console expose masked fields.
        'identity_hash', 'identity_reference', 'cac_hash', 'tin_hash',
        'tin_last4', 'kyb_reference', 'aml_risk_level',
    ];

    protected static function booted(): void
    {
        static::saving(function ($organizer) {
            // Changing the phone number after OTP verification voids
            // the phone factor (and the verified tier built on it):
            // the new number was never proven. The OTP confirm path
            // sets phone + phone_verified_at together, so it is
            // exempt. Bank factor is retained; re-verifying the new
            // phone restores the tier.
            if ($organizer->exists
                && $organizer->isDirty('phone')
                && ! $organizer->isDirty('phone_verified_at')
                && $organizer->getOriginal('phone_verified_at') !== null
                && (string) $organizer->phone !== (string) $organizer->getOriginal('phone')) {
                $organizer->phone_verified_at = null;
                if ($organizer->verificationStatus === 'verified') {
                    $organizer->verificationStatus = 'unverified';
                    $organizer->verified_at = null;
                    $organizer->verification_method = null;
                }
            }
        });

        static::saving(function ($organizer) {
            foreach (['paystack_connect_status', 'flutterwave_connect_status'] as $field) {
                $value = $organizer->getAttribute($field);
                if ($value !== null && ! in_array($value, \App\Features\Payment\Enums\ConnectStatus::values(), true)) {
                    throw \Illuminate\Validation\ValidationException::withMessages([
                        $field => 'Invalid connect status.',
                    ]);
                }
            }
        });
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function events(): HasMany
    {
        return $this->hasMany(Event::class);
    }

    public function refundPolicies(): HasMany
    {
        return $this->hasMany(\App\Features\Refunds\Models\RefundPolicy::class);
    }

    public function tickets(): HasManyThrough
    {
        return $this->hasManyThrough(
            \App\Features\Checkout\Models\Ticket::class,
            Event::class,
            'organizer_id',
            'event_id',
            'id',
            'id'
        );
    }

    public function verificationChecks(): HasMany
    {
        return $this->hasMany(\App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck::class);
    }

    public function payoutMethods(): HasMany
    {
        return $this->hasMany(\App\Features\Payment\Models\OrganizerPayoutMethod::class);
    }

    public function apiKeys(): HasMany
    {
        return $this->hasMany(\App\Models\ApiKey::class);
    }

    public function webhooks(): HasMany
    {
        return $this->hasMany(\App\Models\Webhook::class);
    }

    public function paystackTransactions(): HasMany
    {
        return $this->hasMany(\App\Features\Payment\Models\Transaction::class, 'organizer_id');
    }

    public function flutterwaveTransactions(): HasMany
    {
        return $this->hasMany(\App\Features\Payment\Models\Transaction::class, 'organizer_id');
    }

    public function transactions(): HasMany
    {
        return $this->hasMany(\App\Features\Payment\Models\Transaction::class, 'organizer_id');
    }

    /** Transfer execution records (Features\Payment). */
    public function payouts(): HasMany
    {
        return $this->hasMany(\App\Features\Payment\Models\OrganizerPayout::class);
    }

    /** Settlement ledger entries (Features\Payouts). */
    public function settlementPayouts(): HasMany
    {
        return $this->hasMany(\App\Features\Payouts\Models\Payout::class);
    }

    public function settlementPolicies(): HasMany
    {
        return $this->hasMany(\App\Features\Payouts\Models\SettlementPolicy::class);
    }

    public function activeSettlementPolicy(): \Illuminate\Database\Eloquent\Relations\HasOne
    {
        return $this->hasOne(\App\Features\Payouts\Models\SettlementPolicy::class)
            ->where('is_active', true);
    }

    public function isPaystackConnected(): bool
    {
        return $this->paystack_connect_status === 'enabled'
            && ! empty($this->paystack_subaccount_code);
    }

    public function isFlutterwaveConnected(): bool
    {
        return $this->flutterwave_connect_status === 'enabled'
            && ! empty($this->flutterwave_subaccount_id);
    }

    public function getPaystackConnectionStatus(): string
    {
        $status = $this->paystack_connect_status ?? 'not_connected';

        return $status === 'enabled' && empty($this->paystack_subaccount_code) ? 'pending' : $status;
    }

    public function getFlutterwaveConnectionStatus(): string
    {
        $status = $this->flutterwave_connect_status ?? 'not_connected';

        return $status === 'enabled' && empty($this->flutterwave_subaccount_id) ? 'pending' : $status;
    }

    public function setBioAttribute($value): void
    {
        $this->attributes['bio'] = $value !== null ? trim(substr($value, 0, 500)) : null;
    }

    public function getPublicProfile(): array
    {
        // Deliberately NO userId/user_id: the owning account id is
        // exactly the value a forged-session attacker needs to name
        // a victim, and the public profile has no use for it
        // (pentest 2026-12-29). Owner surfaces use getPrivateProfile().
        if (! $this->isPublic) {
            return [
                'id' => $this->id,
                'displayName' => $this->displayName,
                'isPublic' => false,
                'createdAt' => $this->created_at,
            ];
        }

        $profile = [
            'id' => $this->id,
            'displayName' => $this->displayName,
            'bio' => $this->bio,
            'avatarUrl' => $this->avatarUrl,
            'website' => $this->website,
            'totalEventsCreated' => $this->totalEventsCreated,
            'totalTicketsSold' => $this->totalTicketsSold,
            'isPublic' => true,
            'createdAt' => $this->created_at,
        ];

        if (! $this->hideBrandingColors) {
            $profile['brandingColors'] = $this->brandingColors;
        }

        if (! $this->hideSocialLinks) {
            $profile['socialLinks'] = $this->socialLinks;
        }

        if ($this->emailPublic && $this->email) {
            // Partial #53: a legacy planted profile email (differs
            // from the account email, never ownership-verified)
            // must not be published even before the scrub command
            // (organizers:scrub-legacy-emails) has run.
            $accountEmail = $this->relationLoaded('user')
                ? $this->user?->email
                : User::whereKey($this->user_id ?? $this->userId)->value('email');
            if ($accountEmail && strcasecmp((string) $this->email, (string) $accountEmail) === 0) {
                $profile['email'] = $this->email;
            }
        }

        if ($this->phonePublic) {
            $profile['phone'] = $this->phone;
        }

        return $profile;
    }

    public function getPrivateProfile(): array
    {
        return [
            'id' => $this->id,
            'user_id' => $this->user_id,
            'userId' => $this->userId,
            'displayName' => $this->displayName,
            'bio' => $this->bio,
            'avatarUrl' => $this->avatarUrl,
            'email' => $this->email,
            'phone' => $this->phone,
            'website' => $this->website,
            'socialLinks' => $this->socialLinks,
            'brandingColors' => $this->brandingColors,
            'timezone' => $this->timezone,
            'currency' => $this->currency,
            'country' => $this->country,
            'verificationStatus' => $this->verificationStatus,
            'paymentDefault' => $this->paymentDefault,
            'commissionRate' => $this->commissionRate,
            'isPublic' => $this->isPublic,
            'emailPublic' => $this->emailPublic,
            'phonePublic' => $this->phonePublic,
            'hideSocialLinks' => $this->hideSocialLinks,
            'hideBrandingColors' => $this->hideBrandingColors,
            'notificationPreferences' => $this->notificationPreferences,
            'totalEventsCreated' => $this->totalEventsCreated,
            'totalTicketsSold' => $this->totalTicketsSold,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'deletedAt' => $this->deletedAt,
        ];
    }

    public function recalculateStats(): void
    {
        $this->update([
            'totalEventsCreated' => $this->events()->count(),
            'totalTicketsSold' => $this->tickets()->count(),
        ]);
    }

    /**
     * Whether ticket-sale (payment success) notifications should be sent.
     * Default on when the preference was never set; only an explicit
     * false opts out. Enforced by OrganizerNotificationService.
     */
    public function wantsTicketSaleNotifications(): bool
    {
        $prefs = is_array($this->notificationPreferences) ? $this->notificationPreferences : [];

        return ($prefs['ticketSales'] ?? true) !== false;
    }

    /** Tier 1+ (phone OTP + bank name-match complete). */
    public function isVerifiedTier(): bool
    {
        return $this->verificationStatus === 'verified';
    }

    /** Derived KYC tier 0-3 (factors are truth, column is cache). */
    public function verificationTier(): int
    {
        return app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class)
            ->tier($this);
    }

    /**
     * Whether this organizer has EVER had a payout bank account.
     * Deleting every method must not reset them to "first add":
     * the tombstone (plus the masked bank factor, for rows that
     * predate the tombstone column) keeps every later add a
     * password-gated, cooling-off change.
     */
    public function everHadPayoutMethod(): bool
    {
        return $this->payout_method_ever_added_at !== null
            || $this->bank_verified_at !== null
            || ! empty($this->bank_account_last4);
    }

    /**
     * Record the tombstone on first payout-method creation.
     *
     * One conditional UPDATE, autocommit-safe: the column is
     * guaranteed by migration 2026_12_27_000002, so no
     * Schema::hasColumn introspection (a pooler-poison statement
     * inside caller transactions, prod 2026-12-30), and no save()
     * round-trip through the saving hooks. WHERE ... IS NULL makes
     * concurrent first-adds idempotent.
     */
    public function markPayoutMethodEverAdded(): void
    {
        if ($this->payout_method_ever_added_at !== null) {
            return;
        }
        $now = now();
        $updated = static::query()
            ->whereKey($this->id)
            ->whereNull('payout_method_ever_added_at')
            ->update(['payout_method_ever_added_at' => $now]);
        if ($updated > 0) {
            $this->payout_method_ever_added_at = $now;
            $this->syncOriginalAttribute('payout_method_ever_added_at');
        }
    }

    public function hasPaymentProviderConfigured(): bool
    {
        return $this->isPaystackConnected() || $this->isFlutterwaveConnected();
    }
}
