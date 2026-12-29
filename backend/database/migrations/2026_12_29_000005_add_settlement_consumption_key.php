<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Unique gateway-refund consumption identity.
 *
 * Order / refund / chargeback consumptions already have partial
 * unique indexes, but gateway_refund consumptions are incremental
 * deltas (a payment partially refunded twice consumes two deltas),
 * so payment_id alone cannot be unique. consumption_key encodes
 * the cumulative gateway-refunded total consumed up to and
 * including that delta (gateway_refund:{payment_id}:{cumulative}):
 * a later partial refund raises the cumulative and gets a new key,
 * while a concurrent duplicate computes the same key and is
 * rejected by the partial unique index. Chargebacks use
 * chargeback:{payment_id}.
 *
 * Neon pooler lesson (25P02): NO transaction. Every step is guarded
 * so a rerun after a partial apply resumes. Existing rows are
 * backfilled with their running cumulative per payment. If active
 * duplicate keys already exist, the same delta was consumed twice
 * (double deduction): index creation fails loudly for manual
 * reconciliation instead of silently deleting money rows.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    private const INDEX = 'settlement_consumptions_one_key';

    public function up(): void
    {
        if (! Schema::hasTable('settlement_consumptions')) {
            return;
        }
        if (! Schema::hasColumn('settlement_consumptions', 'consumption_key')) {
            Schema::table('settlement_consumptions', function (Blueprint $t) {
                $t->string('consumption_key')->nullable()->index();
            });
        }

        $this->backfillKeys();

        $driver = DB::connection()->getDriverName();
        if ($driver === 'mysql') {
            // No partial indexes on MySQL; the per-organizer
            // settlement lock is the serialization guard there.
            return;
        }
        if ($this->indexExists()) {
            return;
        }
        $duplicates = DB::table('settlement_consumptions')
            ->select('consumption_key')
            ->whereNotNull('consumption_key')
            ->whereNull('released_at')
            ->groupBy('consumption_key')
            ->havingRaw('COUNT(*) > 1')
            ->count();
        if ($duplicates > 0) {
            throw new RuntimeException(
                "Cannot add unique settlement consumption key: {$duplicates} active consumption_key(s) "
                .'are duplicated (same gateway-refund delta consumed by two settlements). '
                .'Reconcile them manually first — one of each pair is a double deduction.'
            );
        }
        DB::statement(
            'CREATE UNIQUE INDEX ' . self::INDEX
            . ' ON settlement_consumptions (consumption_key)'
            . ' WHERE consumption_key IS NOT NULL AND released_at IS NULL'
        );
    }

    public function down(): void
    {
        if (! Schema::hasTable('settlement_consumptions')) {
            return;
        }
        if (DB::connection()->getDriverName() !== 'mysql') {
            DB::statement('DROP INDEX IF EXISTS ' . self::INDEX);
        }
        if (Schema::hasColumn('settlement_consumptions', 'consumption_key')) {
            Schema::table('settlement_consumptions', function (Blueprint $t) {
                $t->dropColumn('consumption_key');
            });
        }
    }

    private function indexExists(): bool
    {
        $driver = DB::connection()->getDriverName();
        if ($driver === 'pgsql') {
            return DB::table('pg_indexes')->where('indexname', self::INDEX)->exists();
        }
        if ($driver === 'sqlite') {
            return DB::table('sqlite_master')->where('type', 'index')
                ->where('name', self::INDEX)->exists();
        }

        return false;
    }

    private function backfillKeys(): void
    {
        // Chargebacks: one per payment.
        DB::table('settlement_consumptions')
            ->where('kind', 'chargeback')
            ->whereNull('consumption_key')
            ->whereNotNull('payment_id')
            ->orderBy('id')
            ->chunkById(200, function ($rows) {
                foreach ($rows as $row) {
                    DB::table('settlement_consumptions')->where('id', $row->id)
                        ->update(['consumption_key' => 'chargeback:' . $row->payment_id]);
                }
            });

        // Gateway refunds: running cumulative of ACTIVE deltas per
        // payment, in consumption order. Released rows keep a null
        // key (the partial index ignores them either way, and a
        // re-settlement after cancellation recomputes its key).
        $paymentIds = DB::table('settlement_consumptions')
            ->where('kind', 'gateway_refund')
            ->whereNull('released_at')
            ->whereNotNull('payment_id')
            ->distinct()
            ->pluck('payment_id');
        foreach ($paymentIds as $paymentId) {
            $rows = DB::table('settlement_consumptions')
                ->where('kind', 'gateway_refund')
                ->where('payment_id', $paymentId)
                ->whereNull('released_at')
                ->orderBy('created_at')->orderBy('id')
                ->get(['id', 'amount', 'consumption_key']);
            $cumulative = 0.0;
            foreach ($rows as $row) {
                $cumulative = round($cumulative + (float) $row->amount, 2);
                if ($row->consumption_key === null) {
                    DB::table('settlement_consumptions')->where('id', $row->id)
                        ->update(['consumption_key' => 'gateway_refund:' . $paymentId . ':'
                            . number_format($cumulative, 2, '.', '')]);
                }
            }
        }
    }
};
