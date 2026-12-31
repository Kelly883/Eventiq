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
     * delta=-prior).
     *
     * Autocommit conditional UPDATE (no DB::transaction +
     * lockForUpdate, which aborts 25P02 on the Neon pooler): the
     * WHERE balance = expectedPrior clause is the claim, so only
     * one concurrent caller can move the balance off the expected
     * value; the loser affects 0 rows and throws DomainException
     * for the caller to compensate/retry against fresh state.
     */
    public static function adjustExpecting(int $organizerId, string $currency, string $delta, string $expectedPrior): string
    {
        if (! Schema::hasTable('organizer_balances')) {
            return static::balanceFor($organizerId, $currency);
        }
        $expected = Money::normalize($expectedPrior);
        if (Money::compare($delta, '0') === 0) {
            $current = static::balanceFor($organizerId, $currency);
            if (Money::compare($current, $expected) !== 0) {
                throw new \DomainException('Carry balance changed concurrently; retry settlement generation.');
            }

            return $current;
        }
        static::ensureRow($organizerId, $currency);
        $new = Money::add($expected, $delta);
        $claimed = DB::table('organizer_balances')
            ->where('organizer_id', $organizerId)
            ->where('currency', $currency)
            ->where('balance', $expected)
            ->update(['balance' => $new, 'updated_at' => now()]);
        if ($claimed !== 1) {
            throw new \DomainException('Carry balance changed concurrently; retry settlement generation.');
        }

        return $new;
    }

    /**
     * Adjust by a signed delta as ONE atomic increment statement
     * (autocommit): concurrent adjustments serialize on the row
     * inside the statement, never read-modify-write in PHP.
     */
    public static function adjust(int $organizerId, string $currency, string $delta): string
    {
        if (! Schema::hasTable('organizer_balances') || Money::compare($delta, '0') === 0) {
            return static::balanceFor($organizerId, $currency);
        }
        static::ensureRow($organizerId, $currency);
        DB::table('organizer_balances')
            ->where('organizer_id', $organizerId)
            ->where('currency', $currency)
            ->increment('balance', Money::normalize($delta), ['updated_at' => now()]);

        return static::balanceFor($organizerId, $currency);
    }

    /** Insert-or-ignore the zero row; unique(organizer,currency) arbitrates races. */
    private static function ensureRow(int $organizerId, string $currency): void
    {
        DB::table('organizer_balances')->insertOrIgnore([
            'id' => (string) \Illuminate\Support\Str::uuid(),
            'organizer_id' => $organizerId,
            'currency' => $currency,
            'balance' => '0.00',
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }
}
