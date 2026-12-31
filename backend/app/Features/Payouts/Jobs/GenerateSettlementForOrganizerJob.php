<?php

namespace App\Features\Payouts\Jobs;

use App\Features\Payouts\Services\SettlementService;
use App\Models\Organizer;
use Carbon\Carbon;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldBeUnique;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;

/**
 * Audit #59: one queued job per organizer for generate-for-all, so
 * the admin request (and each organizer's 300s settlement lock) is
 * no longer held synchronously for every organizer in sequence.
 * Unique per organizer+period: a double-clicked generate-for-all
 * does not queue duplicate work (generation itself is also
 * idempotent per organizer+period under the organizer lock).
 * Maker attribution is carried through so maker-checker approval
 * still bars the admin who queued the run from approving their own
 * settlements.
 */
class GenerateSettlementForOrganizerJob implements ShouldQueue, ShouldBeUnique
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;

    /** Settlement computation can legitimately run minutes. */
    public int $timeout = 600;

    public int $uniqueFor = 3600;

    public function __construct(
        public int $organizerId,
        public string $periodStart,
        public string $periodEnd,
        public bool $force = false,
        public ?string $calculatedBy = null,
        public ?string $calculatedByUserId = null,
    ) {
    }

    public function uniqueId(): string
    {
        return "settlement:{$this->organizerId}:{$this->periodStart}:{$this->periodEnd}";
    }

    public function handle(SettlementService $settlements): void
    {
        $organizer = Organizer::find($this->organizerId);
        if (! $organizer) {
            return;
        }

        $settlements->generateForOrganizer(
            $organizer,
            Carbon::parse($this->periodStart),
            Carbon::parse($this->periodEnd),
            force: $this->force,
            calculatedBy: $this->calculatedBy,
            calculatedByUserId: $this->calculatedByUserId,
        );
    }
}
