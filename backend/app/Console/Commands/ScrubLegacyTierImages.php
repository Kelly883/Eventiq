<?php

namespace App\Console\Commands;

use App\Support\TierImageUrl;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Audit 2026-12-30 #73 legacy path.
 *
 * Tier-image writes are validated and reads now revalidate
 * (TierImageUrl::sanitize in the tier resources), but URLs stored
 * before the policy — http://127.0.0.1:port, plain-http or
 * off-allowlist hosts — remain in ticket_tiers. This command
 * nulls every stored value that fails the PRODUCTION policy,
 * regardless of the environment it runs in:
 *
 *   php artisan ticketing:scrub-legacy-tier-images           (report)
 *   php artisan ticketing:scrub-legacy-tier-images --apply   (null them)
 */
class ScrubLegacyTierImages extends Command
{
    protected $signature = 'ticketing:scrub-legacy-tier-images
        {--apply : Null tier_image_url values failing the production policy (default: report only)}';

    protected $description = 'Scrub pre-policy ticket tier image URLs (audit #73).';

    public function handle(): int
    {
        if (! Schema::hasTable('ticket_tiers') || ! Schema::hasColumn('ticket_tiers', 'tier_image_url')) {
            $this->error('ticket_tiers.tier_image_url does not exist.');

            return self::FAILURE;
        }
        $apply = (bool) $this->option('apply');
        $scrubbed = 0;

        // Judge by production rules even from a local/testing shell,
        // where localhost/http would otherwise pass.
        $previousEnv = config('app.env');
        config(['app.env' => 'production']);
        try {
            DB::table('ticket_tiers')->whereNotNull('tier_image_url')
                ->where('tier_image_url', '!=', '')
                ->orderBy('id')
                ->chunkById(200, function ($tiers) use ($apply, &$scrubbed) {
                    foreach ($tiers as $tier) {
                        if (TierImageUrl::error($tier->tier_image_url) === null) {
                            continue;
                        }
                        $scrubbed++;
                        $this->line("tier {$tier->id}: stored tier_image_url fails production policy");
                        if ($apply) {
                            DB::table('ticket_tiers')->where('id', $tier->id)
                                ->update(['tier_image_url' => null, 'updated_at' => now()]);
                        }
                    }
                });
        } finally {
            config(['app.env' => $previousEnv]);
        }

        $this->info("invalid={$scrubbed}".($apply ? ' scrubbed' : ' (dry run: nothing written)'));

        return self::SUCCESS;
    }
}
