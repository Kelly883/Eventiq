<?php

namespace App\Features\Payment\Models;

use App\Models\Organizer;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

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
        'payout_available_at', 'gateway',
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
                // No Schema::hasColumn here: account_number_last4 is
                // guaranteed by migration 2026_12_18_000007, and a
                // schema-introspection query inside the saving hook
                // was the statement that surfaced SQLSTATE 25P02 in
                // production (2026-12-30) when the caller wrapped
                // the create in an explicit transaction on the Neon
                // pooler. Saving must be a single statement.
                if ($plain !== '') {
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

    /**
     * API shape: never the full account number, and never the full
     * holder name either (audit #10/#11 residual). Store/verify/index
     * all serialize through here; returning the gateway-resolved
     * name verbatim made first-ever store (no password gate) and
     * verify a holder-name oracle that bypassed the masked
     * resolve-account endpoint. Initials only, as resolve returns;
     * the full name stays server-side for transfers/name matching.
     */
    public function toApiArray(): array
    {
        return [
            'id' => $this->id,
            'organizer_id' => $this->organizer_id,
            'bank_code' => $this->bank_code,
            'bank_name' => $this->bank_name,
            'account_name' => self::maskAccountName($this->account_name),
            'account_name_masked' => true,
            'account_number_last4' => $this->last4(),
            'is_default' => (bool) $this->is_default,
            // Which gateway verified (or will verify) this account.
            // Null only on pre-2026-12-30 rows; the UI then asks for
            // an explicit per-method choice instead of guessing.
            'gateway' => $this->gateway,
            'verification_status' => $this->verification_status ?? 'unverified',
            'verified_at' => $this->verified_at?->toISO8601String(),
            'payout_available_at' => $this->payout_available_at?->toISO8601String(),
            'cooling_off_until' => $this->isCoolingOff() ? $this->payout_available_at->toISO8601String() : null,
            'created_at' => $this->created_at?->toISO8601String(),
            'updated_at' => $this->updated_at?->toISO8601String(),
        ];
    }

    /** "ADEWALE BELLO" -> "A. B."; null/blank stays null. */
    public static function maskAccountName(?string $name): ?string
    {
        $parts = array_filter(preg_split('/\s+/', trim((string) $name)) ?: [],
            fn ($part) => $part !== '');
        if ($parts === []) {
            return null;
        }

        return implode(' ', array_map(
            fn ($part) => mb_strtoupper(mb_substr($part, 0, 1)).'.', $parts));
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
