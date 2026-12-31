<?php

namespace App\Console\Commands;

use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Services\SettlementService;
use App\Models\Organizer;
use Carbon\Carbon;
use Illuminate\Console\Command;

class GenerateSettlements extends Command
{
    protected $signature = 'payouts:generate-settlements
        {--period= : Explicit period as YYYY-MM-DD:YYYY-MM-DD (default: last completed period per policy frequency)}
        {--organizer= : Only this organizer id}
        {--force : Ignore policy hold days}';

    protected $description = 'Generate settlement payouts for organizers from unsettled earnings (idempotent)';

    public function handle(SettlementService $settlements): int
    {
        $created = $skipped = 0;
        // Chunked (audit #59): never load every organizer at once.
        Organizer::query()
            ->when($this->option('organizer'), fn ($q) => $q->where('id', $this->option('organizer')))
            ->orderBy('id')
            ->chunkById(100, function ($organizers) use ($settlements, &$created, &$skipped) {
        foreach ($organizers as $organizer) {
            if ($this->option('period')) {
                [$start, $end] = array_pad(explode(':', $this->option('period'), 2), 2, null);
                $periodStart = Carbon::parse($start)->startOfDay();
                $periodEnd = Carbon::parse($end)->endOfDay();
            } else {
                $policy = SettlementPolicy::resolveFor($organizer);
                [$periodStart, $periodEnd] = SettlementService::lastCompletedPeriod(
                    $policy?->payout_frequency ?? SettlementPolicy::FREQUENCY_WEEKLY
                );
            }

            $result = $settlements->generateForOrganizer(
                $organizer,
                $periodStart,
                $periodEnd,
                force: (bool) $this->option('force'),
                calculatedBy: 'artisan:payouts:generate-settlements',
            );

            if ($result['created']) {
                $created++;
                $this->info("Organizer {$organizer->id}: payout {$result['payout']->id} "
                    . "{$result['payout']->currency} {$result['payout']->payout_amount} "
                    . "({$result['payout']->status->value})");
            } else {
                $skipped++;
                $this->line("Organizer {$organizer->id}: skipped ({$result['skipped_reason']})");
            }
        }
            });

        $this->info("Done. Created {$created}, skipped {$skipped}.");
        return self::SUCCESS;
    }
}
