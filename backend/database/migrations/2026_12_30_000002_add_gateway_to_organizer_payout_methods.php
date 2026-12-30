<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * A payout method must remember which gateway verified it.
 * Previously only the add-form knew the gateway, so the Verify
 * button borrowed whatever the add-form selector happened to say —
 * verifying a Flutterwave account while Paystack was selected
 * probed the wrong gateway and could fail a good account.
 *
 * Nullable: pre-existing rows have no stored gateway. The UI asks
 * for an explicit per-method choice for those and the verify
 * endpoint persists it on success. Rows that match the organizer's
 * bank-verification factor (same bank code + last4) are backfilled
 * from organizers.bank_verification_gateway, which is where that
 * gateway was already recorded.
 *
 * Neon pooler lesson (25P02): NO transaction. Guarded so a rerun
 * after a partial apply resumes.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('organizer_payout_methods')) {
            return;
        }
        if (! Schema::hasColumn('organizer_payout_methods', 'gateway')) {
            Schema::table('organizer_payout_methods', function (Blueprint $t) {
                $t->string('gateway', 20)->nullable();
            });
        }

        if (! Schema::hasTable('organizers')
            || ! Schema::hasColumn('organizers', 'bank_verification_gateway')) {
            return;
        }

        DB::table('organizers')
            ->whereIn('bank_verification_gateway', ['paystack', 'flutterwave'])
            ->whereNotNull('bank_code')
            ->whereNotNull('bank_account_last4')
            ->orderBy('id')
            ->chunkById(200, function ($organizers) {
                foreach ($organizers as $organizer) {
                    DB::table('organizer_payout_methods')
                        ->where('organizer_id', $organizer->id)
                        ->whereNull('gateway')
                        ->where('bank_code', $organizer->bank_code)
                        ->where('account_number_last4', $organizer->bank_account_last4)
                        ->update(['gateway' => $organizer->bank_verification_gateway]);
                }
            });
    }

    public function down(): void
    {
        if (Schema::hasTable('organizer_payout_methods')
            && Schema::hasColumn('organizer_payout_methods', 'gateway')) {
            Schema::table('organizer_payout_methods', function (Blueprint $t) {
                $t->dropColumn('gateway');
            });
        }
    }
};
