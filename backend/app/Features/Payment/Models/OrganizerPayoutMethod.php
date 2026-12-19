<?php

namespace App\Features\Payment\Models;

use App\Models\Organizer;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\Schema;

/**
 * Organizer bank destination. account_number is encrypted at rest
 * (migration 2026_12_18_000007 encrypted existing plaintext rows);
 * only account_number_last4 is ever exposed via the API/audit logs.
 * A changed destination carries payout_available_at (cooling-off)
 * and verification_status from gateway account resolution.
 */
class OrganizerPayoutMethod extends Model
{
    use HasFactory;

    protected $fillable = [
        'organizer_id', 'bank_code', 'bank_name',
        'account_number', 'account_name', 'is_default',
        'account_number_last4', 'verification_status', 'verified_at',
        'payout_available_at',
    ];

    protected $casts = [
        'is_default' => 'boolean',
        'account_number' => 'encrypted',
        'verified_at' => 'datetime',
        'payout_available_at' => 'datetime',
    ];

    protected $hidden = ['account_number'];

    protected static function booted(): void
    {
        static::saving(function (self $method) {
            if ($method->isDirty('account_number') || empty($method->account_number_last4)) {
                $plain = preg_replace('/\D/', '', (string) $method->account_number);
                if ($plain !== '' && Schema::hasColumn('organizer_payout_methods', 'account_number_last4')) {
                    $method->account_number_last4 = substr($plain, -4);
                }
            }
        });
    }

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    public function last4(): ?string
    {
        return $this->account_number_last4
            ?? (filled($this->account_number) ? substr(preg_replace('/\D/', '', (string) $this->account_number), -4) : null);
    }

    public function isCoolingOff(): bool
    {
        return $this->payout_available_at !== null && $this->payout_available_at->isFuture();
    }

    public function isVerified(): bool
    {
        return $this->verification_status === 'verified';
    }

    /** API shape: never the full account number. */
    public function toApiArray(): array
    {
        return [
            'id' => $this->id,
            'organizer_id' => $this->organizer_id,
            'bank_code' => $this->bank_code,
            'bank_name' => $this->bank_name,
            'account_name' => $this->account_name,
            'account_number_last4' => $this->last4(),
            'is_default' => (bool) $this->is_default,
            'verification_status' => $this->verification_status ?? 'unverified',
            'verified_at' => $this->verified_at?->toISO8601String(),
            'payout_available_at' => $this->payout_available_at?->toISO8601String(),
            'cooling_off_until' => $this->isCoolingOff() ? $this->payout_available_at->toISO8601String() : null,
            'created_at' => $this->created_at?->toISO8601String(),
            'updated_at' => $this->updated_at?->toISO8601String(),
        ];
    }

    /** Shape PaymentGatewayService::initiatePayout() expects. */
    public function toBankDetailsArray(): array
    {
        return [
            'account_number' => $this->account_number,
            'bank_code' => $this->bank_code,
            'account_name' => $this->account_name,
        ];
    }
}
