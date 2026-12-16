<?php

namespace App\Features\Payment\Jobs;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Services\PayoutTransferService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

/**
 * Processes one settlement payout transfer, then reconciles
 * gateway-accepted transfers by polling (no transfer webhooks).
 * Safe to dispatch repeatedly: the transfer service claims the
 * payout atomically and the gateway idempotency key is the
 * settlement id.
 */
class ProcessOrganizerPayoutJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 5;

    public function __construct(
        public string $payoutId,
        public ?string $actorId = null,
    ) {
    }

    public function handle(PayoutTransferService $transfers): void
    {
        $payout = Payout::find($this->payoutId);
        if (!$payout) {
            Log::warning('ProcessOrganizerPayoutJob: payout not found', ['payout_id' => $this->payoutId]);
            return;
        }

        if ($payout->status === PayoutStatus::Processing) {
            $payout = $transfers->reconcile($payout);
            if ($payout->status === PayoutStatus::Processing && $this->attempts() < $this->tries) {
                $this->release(300);
            }
            return;
        }

        if (!in_array($payout->status, [PayoutStatus::Approved, PayoutStatus::Failed], true)) {
            return;
        }

        try {
            $payout = $transfers->process($payout, $this->actorId);
        } catch (\Throwable $e) {
            // Payout is already marked failed with backoff by the
            // service; retry via the retryable scope / admin retry,
            // not by blindly re-running this job.
            Log::error('ProcessOrganizerPayoutJob failed', [
                'payout_id' => $this->payoutId,
                'error' => $e->getMessage(),
            ]);
            return;
        }

        if ($payout->status === PayoutStatus::Processing && $this->attempts() < $this->tries) {
            $this->release(300);
        }
    }
}
