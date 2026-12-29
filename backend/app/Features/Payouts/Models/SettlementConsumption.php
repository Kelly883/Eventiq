<?php

namespace App\Features\Payouts\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/**
 * Settled-item ledger: one row per order/refund/chargeback/gateway
 * refund consumed by a settlement. Partial unique indexes (migration
 * 2026_12_18_000007) make double-settlement impossible; cancelling a
 * payout releases its rows (released_at) so earnings can re-settle.
 */
class SettlementConsumption extends Model
{
    use HasUuids;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'payout_id', 'organizer_id', 'kind', 'order_id',
        'refund_request_id', 'payment_id', 'amount', 'currency', 'released_at', 'consumption_key',
    ];

    protected $casts = [
        'amount' => 'decimal:2',
        'released_at' => 'datetime',
    ];

    public function scopeActive($query)
    {
        return $query->whereNull('released_at');
    }
}
