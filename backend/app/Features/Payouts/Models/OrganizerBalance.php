<?php

namespace App\Features\Payouts\Models;

use App\Features\Payouts\Support\Money;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Signed organizer carry balance per currency. Negative = clawback
 * debt (refunds/chargebacks exceeded earnings) carried into the next
 * settlement; it is never silently dropped.
 */
class OrganizerBalance extends Model
{
    use HasUuids;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = ['organizer_id', 'currency', 'balance'];

    protected $casts = ['balance' => 'decimal:2'];

    public static function balanceFor(int $organizerId, string $currency): string
    {
        if (! Schema::hasTable('organizer_balances')) {
            return '0.00';
        }
        $row = static::query()->where('organizer_id', $organizerId)
            ->where('currency', $currency)->first();

        return $row ? Money::normalize((string) $row->balance) : '0.00';
    }

    /**
     * Adjust only if the current balance still equals the prior
     * balance the caller baked into its payout amount. Two
     * concurrent settlements over disjoint orders both reading the
     * same positive carry would otherwise pay it twice (both apply
     * delta=-prior). On mismatch the caller's transaction rolls
     * back and generation can be retried against fresh state.
     */
    public static function adjustExpecting(int $organizerId, string $currency, string $delta, string $expectedPrior): string
    {
        if (! Schema::hasTable('organizer_balances')) {
            return static::balanceFor($organizerId, $currency);
        }
        $row = static::query()->where('organizer_id', $organizerId)
            ->where('currency', $currency)->lockForUpdate()->first();
        $current = $row ? Money::normalize((string) $row->balance) : '0.00';
        if (Money::compare($current, Money::normalize($expectedPrior)) !== 0) {
            throw new \DomainException('Carry balance changed concurrently; retry settlement generation.');
        }
        if (Money::compare($delta, '0') === 0) {
            return $current;
        }

        return static::adjust($organizerId, $currency, $delta);
    }

    /** Adjust by a signed delta inside the caller's transaction. */
    public static function adjust(int $organizerId, string $currency, string $delta): string
    {
        if (! Schema::hasTable('organizer_balances') || Money::compare($delta, '0') === 0) {
            return static::balanceFor($organizerId, $currency);
        }
        $row = static::query()->where('organizer_id', $organizerId)
            ->where('currency', $currency)->lockForUpdate()->first();
        if (! $row) {
            // Insert-or-ignore race guard, then re-read under lock.
            DB::table('organizer_balances')->insertOrIgnore([
                'id' => (string) \Illuminate\Support\Str::uuid(),
                'organizer_id' => $organizerId,
                'currency' => $currency,
                'balance' => '0.00',
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            $row = static::query()->where('organizer_id', $organizerId)
                ->where('currency', $currency)->lockForUpdate()->first();
        }
        $new = Money::add((string) $row->balance, $delta);
        $row->update(['balance' => $new]);

        return $new;
    }
}
