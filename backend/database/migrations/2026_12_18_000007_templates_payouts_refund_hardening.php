<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Templates + payouts + refund hardening:
 *  - one ACTIVE template per type (email + push): older duplicates are
 *    deactivated (newest kept), then a partial unique index enforces it.
 *  - settlement_consumptions: the settled-item ledger. Partial unique
 *    indexes make double-settling an order / refund / chargeback
 *    impossible at the DB level; cancelling a payout releases its rows
 *    (released_at) so the earnings can settle again.
 *  - settlement_baselines: per-organizer historical cutoff so the first
 *    engine run never sweeps earnings that may already have been paid
 *    outside the system. Backfilled from existing payouts' earliest
 *    period start.
 *  - organizer_balances: signed carry balance (negative = clawback debt
 *    carried into the next settlement).
 *  - payouts: deterministic gateway_reference, fraud-override audit
 *    fields, balance carry fields.
 *  - organizer_payout_methods: account_number encrypted at rest
 *    (existing plaintext rows are encrypted in place), last4 for
 *    display/audit, verification + cooling-off (payout_available_at).
 *
 * Neon pooler lesson (25P02): NO transaction. Every step is guarded
 * (hasTable/hasColumn/index-exists checks) so a rerun after a partial
 * apply resumes instead of failing. Id columns in new tables are
 * strings with plain indexes — no FK type-mismatch risk on PG.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $this->templateActiveUniques();
        $this->settlementLedgerTables();
        $this->payoutColumns();
        $this->payoutMethodEncryption();
    }

    public function down(): void
    {
        foreach ([
            'email_templates_one_active_per_type',
            'push_templates_one_active_per_type',
        ] as $index) {
            $table = str_starts_with($index, 'email') ? 'email_templates' : 'push_notification_templates';
            if (Schema::hasTable($table)) {
                try {
                    DB::statement("DROP INDEX IF EXISTS {$index}");
                } catch (\Throwable) {
                }
            }
        }
        Schema::dropIfExists('settlement_consumptions');
        Schema::dropIfExists('settlement_baselines');
        Schema::dropIfExists('organizer_balances');
        // payout / payout-method columns are additive and may hold live
        // money state (gateway references, encrypted accounts): keep them.
    }

    private function indexExists(string $index): bool
    {
        $driver = DB::connection()->getDriverName();
        if ($driver === 'pgsql') {
            return DB::table('pg_indexes')->where('indexname', $index)->exists();
        }
        if ($driver === 'sqlite') {
            return DB::table('sqlite_master')->where('type', 'index')->where('name', $index)->exists();
        }

        return false;
    }

    private function templateActiveUniques(): void
    {
        foreach ([
            ['email_templates', 'email_templates_one_active_per_type'],
            ['push_notification_templates', 'push_templates_one_active_per_type'],
        ] as [$table, $index]) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, 'is_active')
                || ! Schema::hasColumn($table, 'type')) {
                continue;
            }
            // Deactivate all but the newest active row per type so the
            // partial unique index can be created on existing data.
            $types = DB::table($table)->where('is_active', true)
                ->whereNull('deleted_at')
                ->select('type')->groupBy('type')
                ->havingRaw('COUNT(*) > 1')->pluck('type');
            foreach ($types as $type) {
                $keep = DB::table($table)->where('is_active', true)->whereNull('deleted_at')
                    ->where('type', $type)->orderByDesc('updated_at')->orderByDesc('created_at')
                    ->value('id');
                DB::table($table)->where('is_active', true)->whereNull('deleted_at')
                    ->where('type', $type)->where('id', '!=', $keep)
                    ->update(['is_active' => false, 'updated_at' => now()]);
            }
            if (! $this->indexExists($index)) {
                DB::statement(
                    "CREATE UNIQUE INDEX {$index} ON {$table} (type) "
                    .'WHERE is_active AND deleted_at IS NULL'
                );
            }
        }
    }

    private function settlementLedgerTables(): void
    {
        if (! Schema::hasTable('settlement_consumptions')) {
            Schema::create('settlement_consumptions', function (Blueprint $t) {
                $t->uuid('id')->primary();
                $t->string('payout_id')->index();
                $t->unsignedBigInteger('organizer_id')->index();
                // kind: order | refund | chargeback | gateway_refund
                $t->string('kind', 32);
                $t->string('order_id')->nullable()->index();
                $t->string('refund_request_id')->nullable()->index();
                $t->string('payment_id')->nullable()->index();
                $t->decimal('amount', 14, 2)->default(0);
                $t->string('currency', 3)->default('NGN');
                $t->timestamp('released_at')->nullable();
                $t->timestamps();
            });
        }
        foreach ([
            'settlement_consumptions_one_order' =>
                "CREATE UNIQUE INDEX settlement_consumptions_one_order ON settlement_consumptions (order_id) WHERE kind = 'order' AND released_at IS NULL AND order_id IS NOT NULL",
            'settlement_consumptions_one_refund' =>
                "CREATE UNIQUE INDEX settlement_consumptions_one_refund ON settlement_consumptions (refund_request_id) WHERE kind = 'refund' AND released_at IS NULL AND refund_request_id IS NOT NULL",
            'settlement_consumptions_one_chargeback' =>
                "CREATE UNIQUE INDEX settlement_consumptions_one_chargeback ON settlement_consumptions (payment_id) WHERE kind = 'chargeback' AND released_at IS NULL AND payment_id IS NOT NULL",
        ] as $index => $sql) {
            if (Schema::hasTable('settlement_consumptions') && ! $this->indexExists($index)) {
                DB::statement($sql);
            }
        }

        if (! Schema::hasTable('settlement_baselines')) {
            Schema::create('settlement_baselines', function (Blueprint $t) {
                $t->uuid('id')->primary();
                $t->unsignedBigInteger('organizer_id')->unique();
                $t->timestamp('baseline_at');
                $t->string('source', 64)->default('first_run');
                $t->string('established_by')->nullable();
                $t->string('reason')->nullable();
                $t->timestamps();
            });
        }
        // Backfill: organizers who already have payouts have an implicit
        // baseline at their earliest settled period start.
        if (Schema::hasTable('settlement_baselines') && Schema::hasTable('payouts')) {
            $rows = DB::table('payouts')->whereNull('deleted_at')
                ->select('organizer_id')
                ->selectRaw('MIN(settlement_period_start_date) as baseline_at')
                ->groupBy('organizer_id')->get();
            foreach ($rows as $row) {
                if ($row->baseline_at === null) {
                    continue;
                }
                if (DB::table('settlement_baselines')->where('organizer_id', $row->organizer_id)->exists()) {
                    continue;
                }
                DB::table('settlement_baselines')->insert([
                    'id' => (string) \Illuminate\Support\Str::uuid(),
                    'organizer_id' => $row->organizer_id,
                    'baseline_at' => $row->baseline_at,
                    'source' => 'backfill_existing_payouts',
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            }
        }

        if (! Schema::hasTable('organizer_balances')) {
            Schema::create('organizer_balances', function (Blueprint $t) {
                $t->uuid('id')->primary();
                $t->unsignedBigInteger('organizer_id')->index();
                $t->string('currency', 3)->default('NGN');
                // Signed: negative is clawback debt owed by the organizer.
                $t->decimal('balance', 14, 2)->default(0);
                $t->timestamps();
                $t->unique(['organizer_id', 'currency']);
            });
        }
    }

    private function payoutColumns(): void
    {
        if (Schema::hasTable('payouts')) {
            $add = [
                'gateway_reference' => fn (Blueprint $t) => $t->string('gateway_reference')->nullable(),
                'fraud_override_by' => fn (Blueprint $t) => $t->string('fraud_override_by')->nullable(),
                'fraud_override_at' => fn (Blueprint $t) => $t->timestamp('fraud_override_at')->nullable(),
                'fraud_override_reason' => fn (Blueprint $t) => $t->string('fraud_override_reason')->nullable(),
                'balance_carry_applied' => fn (Blueprint $t) => $t->decimal('balance_carry_applied', 14, 2)->default(0),
                'carry_forward_amount' => fn (Blueprint $t) => $t->decimal('carry_forward_amount', 14, 2)->default(0),
            ];
            foreach ($add as $column => $definition) {
                if (! Schema::hasColumn('payouts', $column)) {
                    Schema::table('payouts', $definition);
                }
            }
            if (Schema::hasColumn('payouts', 'gateway_reference')
                && ! $this->indexExists('payouts_gateway_reference_unique')) {
                DB::statement(
                    'CREATE UNIQUE INDEX payouts_gateway_reference_unique ON payouts (gateway_reference) '
                    .'WHERE gateway_reference IS NOT NULL'
                );
            }
        }

        if (Schema::hasTable('organizer_payouts')
            && Schema::hasColumn('organizer_payouts', 'reference')
            && ! $this->indexExists('organizer_payouts_reference_unique')) {
            $dupes = DB::table('organizer_payouts')->whereNotNull('reference')
                ->select('reference')->groupBy('reference')
                ->havingRaw('COUNT(*) > 1')->exists();
            if (! $dupes) {
                DB::statement(
                    'CREATE UNIQUE INDEX organizer_payouts_reference_unique ON organizer_payouts (reference) '
                    .'WHERE reference IS NOT NULL'
                );
            }
        }
    }

    private function payoutMethodEncryption(): void
    {
        if (! Schema::hasTable('organizer_payout_methods')) {
            return;
        }
        $add = [
            'account_number_last4' => fn (Blueprint $t) => $t->string('account_number_last4', 4)->nullable(),
            'verification_status' => fn (Blueprint $t) => $t->string('verification_status', 32)->default('unverified'),
            'verified_at' => fn (Blueprint $t) => $t->timestamp('verified_at')->nullable(),
            'payout_available_at' => fn (Blueprint $t) => $t->timestamp('payout_available_at')->nullable(),
        ];
        foreach ($add as $column => $definition) {
            if (! Schema::hasColumn('organizer_payout_methods', $column)) {
                Schema::table('organizer_payout_methods', $definition);
            }
        }
        if (Schema::hasColumn('organizer_payout_methods', 'account_number')) {
            // Encrypted payloads are longer than a NUBAN; widen to text.
            try {
                Schema::table('organizer_payout_methods', function (Blueprint $t) {
                    $t->text('account_number')->change();
                });
            } catch (\Throwable) {
                // Already text / driver quirk: encryption below still runs.
            }
            // Encrypt existing plaintext rows in place (resumable: rows
            // that already decrypt are skipped, only last4 is backfilled).
            DB::table('organizer_payout_methods')
                ->select(['id', 'account_number', 'account_number_last4'])
                ->orderBy('id')
                ->chunkById(200, function ($rows) {
                    foreach ($rows as $row) {
                        $raw = (string) ($row->account_number ?? '');
                        if ($raw === '') {
                            continue;
                        }
                        try {
                            $plain = Crypt::decryptString($raw);
                            $encrypted = $raw;
                        } catch (\Throwable) {
                            $plain = $raw;
                            $encrypted = Crypt::encryptString($raw);
                        }
                        DB::table('organizer_payout_methods')->where('id', $row->id)->update([
                            'account_number' => $encrypted,
                            'account_number_last4' => $row->account_number_last4
                                ?? substr(preg_replace('/\D/', '', $plain), -4),
                        ]);
                    }
                });
        }
    }
};
