<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Audit 2026-12-30 #53 legacy path.
 *
 * New organizer-email changes must match the account email, and
 * contact/notification mail already ignores a mismatched profile
 * email — but addresses planted before the fix are still stored,
 * and emailPublic can still publish a third party's address on the
 * public profile. This command scrubs them:
 *
 *   php artisan organizers:scrub-legacy-emails           (report)
 *   php artisan organizers:scrub-legacy-emails --apply   (null + unpublish)
 *
 * A profile email is legacy-planted when it differs (case-
 * insensitively) from the owning account's email, or the owner row
 * is gone. Matching emails are left alone. Only organizer ids are
 * printed, never the planted addresses.
 */
class ScrubLegacyOrganizerEmails extends Command
{
    protected $signature = 'organizers:scrub-legacy-emails
        {--apply : Null planted profile emails and unpublish them (default: report only)}';

    protected $description = 'Scrub pre-fix unverified organizer profile emails (audit #53).';

    public function handle(): int
    {
        if (! Schema::hasTable('organizers') || ! Schema::hasTable('users')) {
            $this->error('organizers/users table does not exist.');

            return self::FAILURE;
        }
        $apply = (bool) $this->option('apply');
        $hasUserId = Schema::hasColumn('organizers', 'userId');
        $scrubbed = 0;

        DB::table('organizers')->whereNotNull('email')->where('email', '!=', '')
            ->orderBy('id')
            ->chunkById(200, function ($organizers) use ($apply, $hasUserId, &$scrubbed) {
                foreach ($organizers as $organizer) {
                    $ownerId = $organizer->user_id ?? ($hasUserId ? $organizer->userId : null);
                    $accountEmail = $ownerId
                        ? DB::table('users')->where('id', $ownerId)->value('email') : null;
                    if ($accountEmail
                        && strcasecmp((string) $organizer->email, (string) $accountEmail) === 0) {
                        continue;
                    }
                    $scrubbed++;
                    $this->line("organizer {$organizer->id}: planted profile email"
                        .($organizer->emailPublic ? ' (currently public)' : ''));
                    if ($apply) {
                        DB::table('organizers')->where('id', $organizer->id)->update([
                            'email' => null,
                            'emailPublic' => false,
                            'updated_at' => now(),
                        ]);
                    }
                }
            });

        $this->info("planted={$scrubbed}".($apply ? ' scrubbed' : ' (dry run: nothing written)'));

        return self::SUCCESS;
    }
}
