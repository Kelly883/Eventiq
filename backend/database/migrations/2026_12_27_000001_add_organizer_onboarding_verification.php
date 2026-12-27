<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Organizer onboarding verification (Tier 0 gates).
 *
 * Adds the two verification factors (phone OTP, bank account
 * name-match) plus the first-publish approval marker to organizers.
 * Only masked bank details are stored here (last4 + bank code +
 * resolved holder name); the full account number, when the organizer
 * saves it as a payout destination, lives encrypted in
 * organizer_payout_methods per the existing convention. No BVN/NIN
 * is collected or stored.
 *
 * Guarded/resumable per sibling convention (withinTransaction=false,
 * per-column hasColumn checks) so a partially landed run on managed
 * Postgres behind a pooler can simply be re-run.
 *
 * Backfill: organizers who already have a published event are marked
 * first-publish-approved so the Tier 0 first-event review gate never
 * applies retroactively to organizers already selling.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('organizers')) {
            return;
        }

        $columns = [
            'phone_verified_at' => fn (Blueprint $t) => $t->timestamp('phone_verified_at')->nullable(),
            'bank_verified_at' => fn (Blueprint $t) => $t->timestamp('bank_verified_at')->nullable(),
            'bank_verification_gateway' => fn (Blueprint $t) => $t->string('bank_verification_gateway', 32)->nullable(),
            'bank_code' => fn (Blueprint $t) => $t->string('bank_code', 16)->nullable(),
            'bank_account_last4' => fn (Blueprint $t) => $t->string('bank_account_last4', 4)->nullable(),
            'bank_account_name' => fn (Blueprint $t) => $t->string('bank_account_name')->nullable(),
            'verified_at' => fn (Blueprint $t) => $t->timestamp('verified_at')->nullable(),
            'verification_method' => fn (Blueprint $t) => $t->string('verification_method', 64)->nullable(),
            'first_publish_approved_at' => fn (Blueprint $t) => $t->timestamp('first_publish_approved_at')->nullable(),
        ];

        foreach ($columns as $name => $definition) {
            if (! Schema::hasColumn('organizers', $name)) {
                Schema::table('organizers', $definition);
            }
        }

        // Grandfather organizers already selling: a published event
        // means the first-publish review is already behind them.
        if (Schema::hasTable('events') && Schema::hasColumn('events', 'organizer_id')) {
            DB::table('organizers')
                ->whereNull('first_publish_approved_at')
                ->whereExists(function ($query) {
                    $query->select(DB::raw(1))
                        ->from('events')
                        ->whereColumn('events.organizer_id', 'organizers.id')
                        ->where('events.status', 'published');
                })
                ->update(['first_publish_approved_at' => now()]);
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable('organizers')) {
            return;
        }

        $drop = array_values(array_filter([
            'phone_verified_at',
            'bank_verified_at',
            'bank_verification_gateway',
            'bank_code',
            'bank_account_last4',
            'bank_account_name',
            'verified_at',
            'verification_method',
            'first_publish_approved_at',
        ], fn (string $name) => Schema::hasColumn('organizers', $name)));

        if ($drop !== []) {
            Schema::table('organizers', fn (Blueprint $t) => $t->dropColumn($drop));
        }
    }
};
