<?php

namespace App\Features\Payouts\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/**
 * Per-organizer historical cutoff: earnings before baseline_at are
 * never swept by the settlement engine (they may already have been
 * paid outside the system). Established on first engine/manual run
 * at that period's start; an admin can move it explicitly (audited).
 */
class SettlementBaseline extends Model
{
    use HasUuids;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'organizer_id', 'baseline_at', 'source', 'established_by', 'reason',
    ];

    protected $casts = ['baseline_at' => 'datetime'];
}
