<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Payout-method tombstone: the first time an organizer ever adds a
 * payout bank account. Deleting every method must not reset the
 * account to "first add" state — otherwise a stolen session could
 * delete the real destination and add an attacker's account with no
 * password re-authentication and no cooling-off. Once this timestamp
 * is set, every subsequent add is a change (password + cooling-off).
 *
 * Backfill: organizers who already have a payout method, or whose
 * masked bank factor is recorded, have clearly had a method before.
 *
 * Guarded/resumable per sibling convention.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('organizers')) {
            return;
        }
        if (! Schema::hasColumn('organizers', 'payout_method_ever_added_at')) {
            Schema::table('organizers', function (Blueprint $t) {
                $t->timestamp('payout_method_ever_added_at')->nullable();
            });
        }

        $now = now();
        if (Schema::hasTable('organizer_payout_methods')) {
            DB::table('organizers')
                ->whereNull('payout_method_ever_added_at')
                ->whereExists(function ($query) {
                    $query->select(DB::raw(1))
                        ->from('organizer_payout_methods')
                        ->whereColumn('organizer_payout_methods.organizer_id', 'organizers.id');
                })
                ->update(['payout_method_ever_added_at' => $now]);
        }
        if (Schema::hasColumn('organizers', 'bank_verified_at')) {
            DB::table('organizers')
                ->whereNull('payout_method_ever_added_at')
                ->whereNotNull('bank_verified_at')
                ->update(['payout_method_ever_added_at' => $now]);
        }
        if (Schema::hasColumn('organizers', 'bank_account_last4')) {
            DB::table('organizers')
                ->whereNull('payout_method_ever_added_at')
                ->whereNotNull('bank_account_last4')
                ->update(['payout_method_ever_added_at' => $now]);
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('organizers')
            && Schema::hasColumn('organizers', 'payout_method_ever_added_at')) {
            Schema::table('organizers', fn (Blueprint $t) => $t->dropColumn('payout_method_ever_added_at'));
        }
    }
};
