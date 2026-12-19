<?php

namespace App\Console\Commands;

use App\Features\Payouts\Services\PayoutTransferService;
use Illuminate\Console\Command;

/**
 * Reconcile stale processing payouts against the gateway and, when
 * PAYOUTS_AUTO_DISPATCH is enabled, dispatch approved settlements.
 */
class SweepPayouts extends Command
{
    protected $signature = 'payouts:sweep {--minutes= : Stale-processing window in minutes}';

    protected $description = 'Reconcile stale processing payouts; auto-dispatch approved when enabled';

    public function handle(PayoutTransferService $transfers): int
    {
        $counts = $transfers->sweepStaleProcessing(
            $this->option('minutes') !== null ? (int) $this->option('minutes') : null
        );
        $dispatched = $transfers->dispatchApproved();
        $this->info(sprintf(
            'Stale sweep: checked %d, completed %d, failed %d, redispatched %d. Auto-dispatched %d approved.',
            $counts['checked'], $counts['completed'], $counts['failed'],
            $counts['redispatched'], $dispatched
        ));

        return self::SUCCESS;
    }
}
