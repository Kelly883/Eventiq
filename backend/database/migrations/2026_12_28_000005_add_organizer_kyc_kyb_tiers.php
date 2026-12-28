<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Organizer KYC/KYB tiers 2-3 + AML screening (phases B-D).
 *
 * Privacy: raw BVN/NIN/CAC/TIN are NEVER stored. Organizers carry only
 * last4 + an HMAC hash (duplicate detection) + provider/reference and
 * timestamps; every attempt is an organizer_verification_checks row
 * with the same masked shape. Guarded/resumable like siblings.
 *
 * Backfill: existing verified (phone+bank) organizers become tier 1;
 * nobody is grandfathered into tier 2/3 or AML clearance.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('organizers')) {
            $columns = [
                'verification_tier' => fn (Blueprint $t) => $t->unsignedTinyInteger('verification_tier')->default(0),
                'kyc_status' => fn (Blueprint $t) => $t->string('kyc_status', 32)->default('not_started'),
                'identity_type' => fn (Blueprint $t) => $t->string('identity_type', 16)->nullable(),
                'identity_last4' => fn (Blueprint $t) => $t->string('identity_last4', 4)->nullable(),
                'identity_hash' => fn (Blueprint $t) => $t->string('identity_hash', 64)->nullable(),
                'identity_provider' => fn (Blueprint $t) => $t->string('identity_provider', 64)->nullable(),
                'identity_reference' => fn (Blueprint $t) => $t->string('identity_reference', 128)->nullable(),
                'identity_verified_at' => fn (Blueprint $t) => $t->timestamp('identity_verified_at')->nullable(),
                'identity_expires_at' => fn (Blueprint $t) => $t->timestamp('identity_expires_at')->nullable(),
                'kyb_status' => fn (Blueprint $t) => $t->string('kyb_status', 32)->default('not_started'),
                'business_name' => fn (Blueprint $t) => $t->string('business_name')->nullable(),
                'business_type' => fn (Blueprint $t) => $t->string('business_type', 64)->nullable(),
                'cac_last4' => fn (Blueprint $t) => $t->string('cac_last4', 4)->nullable(),
                'cac_hash' => fn (Blueprint $t) => $t->string('cac_hash', 64)->nullable(),
                'tin_last4' => fn (Blueprint $t) => $t->string('tin_last4', 4)->nullable(),
                'tin_hash' => fn (Blueprint $t) => $t->string('tin_hash', 64)->nullable(),
                'kyb_provider' => fn (Blueprint $t) => $t->string('kyb_provider', 64)->nullable(),
                'kyb_reference' => fn (Blueprint $t) => $t->string('kyb_reference', 128)->nullable(),
                'kyb_verified_at' => fn (Blueprint $t) => $t->timestamp('kyb_verified_at')->nullable(),
                'kyb_expires_at' => fn (Blueprint $t) => $t->timestamp('kyb_expires_at')->nullable(),
                'aml_status' => fn (Blueprint $t) => $t->string('aml_status', 32)->default('not_screened'),
                'aml_risk_level' => fn (Blueprint $t) => $t->string('aml_risk_level', 16)->nullable(),
                'aml_screened_at' => fn (Blueprint $t) => $t->timestamp('aml_screened_at')->nullable(),
                'aml_expires_at' => fn (Blueprint $t) => $t->timestamp('aml_expires_at')->nullable(),
            ];
            foreach ($columns as $name => $definition) {
                if (! Schema::hasColumn('organizers', $name)) {
                    Schema::table('organizers', $definition);
                }
            }
            foreach (['identity_hash', 'cac_hash'] as $indexColumn) {
                try {
                    Schema::table('organizers', fn (Blueprint $t) => $t->index($indexColumn));
                } catch (\Throwable) {
                    // Index already exists on a resumed run.
                }
            }
            if (Schema::hasColumn('organizers', 'verificationStatus')) {
                DB::table('organizers')
                    ->where('verificationStatus', 'verified')
                    ->where('verification_tier', 0)
                    ->update(['verification_tier' => 1]);
            }
        }

        if (! Schema::hasTable('organizer_verification_checks')) {
            Schema::create('organizer_verification_checks', function (Blueprint $t) {
                $t->id();
                $t->foreignId('organizer_id')->constrained('organizers')->cascadeOnDelete();
                // identity_bvn|identity_nin|business_kyb|aml_screening
                $t->string('type', 32);
                $t->string('provider', 64);
                // pending|passed|failed|manual_review|error|rejected
                $t->string('status', 32)->default('pending');
                $t->string('reference', 128)->nullable();
                $t->string('subject_last4', 4)->nullable();
                $t->string('subject_hash', 64)->nullable();
                $t->boolean('name_match')->nullable();
                $t->boolean('dob_match')->nullable();
                $t->string('risk_level', 16)->nullable();
                $t->string('result_code', 64)->nullable();
                // Allowlisted, scrubbed detail only (never raw numbers,
                // DOB, provider payloads or credentials).
                $t->json('metadata')->nullable();
                $t->string('reviewed_by', 64)->nullable();
                $t->timestamp('reviewed_at')->nullable();
                $t->text('review_note')->nullable();
                $t->timestamp('expires_at')->nullable();
                $t->timestamps();
                $t->index(['organizer_id', 'type', 'status']);
                $t->index(['status', 'type']);
                $t->index('subject_hash');
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('organizer_verification_checks');
        if (! Schema::hasTable('organizers')) {
            return;
        }
        $drop = array_values(array_filter([
            'verification_tier', 'kyc_status', 'identity_type', 'identity_last4',
            'identity_hash', 'identity_provider', 'identity_reference',
            'identity_verified_at', 'identity_expires_at', 'kyb_status',
            'business_name', 'business_type', 'cac_last4', 'cac_hash',
            'tin_last4', 'tin_hash', 'kyb_provider', 'kyb_reference',
            'kyb_verified_at', 'kyb_expires_at', 'aml_status',
            'aml_risk_level', 'aml_screened_at', 'aml_expires_at',
        ], fn (string $name) => Schema::hasColumn('organizers', $name)));
        if ($drop !== []) {
            Schema::table('organizers', fn (Blueprint $t) => $t->dropColumn($drop));
        }
    }
};
