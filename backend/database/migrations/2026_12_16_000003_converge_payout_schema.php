<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Converge the payout (settlement ledger) schema across drivers.
 *
 * SettlementPolicy / PayoutCalculationItem had no UUID generation,
 * Payout could not be created on Postgres (legacy NOT NULL
 * event_id/amount), organizer_id was uuid on PG vs bigint organizers,
 * blanket UNIQUE(organizer_tier) blocked per-organizer policies, and
 * nothing prevented double payouts for the same organizer+period.
 *
 * Approach (same family as 000001/000002): read existing rows, rebuild
 * the four ledger tables with the target schema, remap every FK
 * through old->uuid id maps, backfill from legacy columns, resolve
 * unique conflicts deterministically (later duplicates are cancelled /
 * deactivated / nulled — never silently dropped), then add partial
 * uniques (generated-column equivalents on MySQL), append-only
 * triggers for calculations AND items, and a status check constraint.
 *
 * down() is lossy: UUID conversion and dropped legacy columns are
 * not restored.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    private array $policyMap = [];
    private array $existingIds = [];
    private array $payoutMap = [];
    private array $calculationMap = [];

    /** Table-existence snapshot taken BEFORE any transaction opens. */
    private array $tableExistsCache = [];

    public function up(): void
    {
        // 2026-12-17 prod: this migration wrapped converge() — including
        // Schema::hasTable() introspection and the row reads — in an
        // explicit DB::transaction, and the first read
        // (select * from settlement_policies) failed SQLSTATE[25P02]
        // "current transaction is aborted" with no PHP-visible prior
        // error. That is the documented managed-Postgres (Neon/pooler)
        // pattern the other 306 migrations avoid by opting out of the
        // transaction wrapper: introspection inside a transaction can
        // poison it. Fix: every introspection statement and row read
        // happens in autocommit BEFORE the transaction opens; the
        // transaction then contains only DDL + inserts, with no
        // swallowed try/catch inside it (a swallowed failure on
        // Postgres aborts the transaction and every later statement
        // fails 25P02). Ledger rebuild atomicity is preserved.
        $state = $this->readCurrentState();

        if (DB::getDriverName() === 'pgsql') {
            DB::transaction(fn () => $this->converge($state));
            return;
        }
        $this->converge($state);
    }

    /** All introspection + reads, in autocommit. Never inside a txn. */
    private function readCurrentState(): array
    {
        foreach ([
            'settlement_policies', 'payouts', 'payout_calculations',
            'payout_calculation_items', 'organizers', 'users', 'events',
            'orders', 'refund_requests', 'organizer_payout_methods',
            'organizer_payouts',
        ] as $table) {
            $this->tableExistsCache[$table] = $this->tableExists($table);
        }

        $rows = [];
        foreach (['settlement_policies', 'payouts', 'payout_calculations', 'payout_calculation_items'] as $table) {
            $rows[$table] = $this->tableExistsCache[$table]
                ? DB::table($table)->get()->map(fn ($r) => (array) $r)->all()
                : [];
        }

        $this->buildIdMaps($rows);

        // Legacy rows may reference parents that no longer exist;
        // those FKs are nulled on rebuild instead of failing it.
        foreach (['organizers', 'users', 'events', 'orders', 'refund_requests', 'organizer_payout_methods'] as $table) {
            $this->existingIds[$table] = $this->tableExistsCache[$table] && $this->columnExists($table, 'id')
                ? array_flip(DB::table($table)->pluck('id')->map(fn ($id) => (string) $id)->all())
                : null;
        }

        // organizer_payouts shape, for fixOrganizerPayouts().
        $organizerPayouts = ['rows' => []];
        if ($this->tableExistsCache['organizer_payouts']) {
            $organizerPayouts['has_attempt_count'] = $this->columnExists('organizer_payouts', 'attempt_count');
            $organizerPayouts['has_settlement_id'] = $this->columnExists('organizer_payouts', 'settlement_id');
            if ($organizerPayouts['has_settlement_id']) {
                $organizerPayouts['settlement_id_type'] = $this->columnType('organizer_payouts', 'settlement_id');
                $organizerPayouts['settlement_fk_exists'] = $this->constraintExists('organizer_payouts_settlement_id_foreign');
                $organizerPayouts['rows'] = DB::table('organizer_payouts')
                    ->whereNotNull('settlement_id')->get(['id', 'settlement_id'])
                    ->map(fn ($r) => (array) $r)->all();
            }
        }

        return ['rows' => $rows, 'organizer_payouts' => $organizerPayouts];
    }

    private function converge(array $state): void
    {
        $driver = DB::getDriverName();
        $rows = $state['rows'];

        $this->disableForeignKeys($driver);
        try {
            $this->dropAppendOnlyTriggers($driver);
            foreach (['payout_calculation_items', 'payout_calculations', 'payouts', 'settlement_policies'] as $table) {
                Schema::dropIfExists($table);
            }
            $this->createTargetTables();
            $this->insertRows($rows);
        } finally {
            $this->enableForeignKeys($driver);
        }

        $this->createUniquesAndIndexes($driver);
        $this->createAppendOnlyTriggers($driver);
        $this->fixOrganizerPayouts($driver, $state['organizer_payouts']);
    }

    public function down(): void
    {
        // Lossy by design.
        $driver = DB::getDriverName();
        foreach ([
            'idx_payouts_active_period_unique',
            'idx_settlement_policies_active_organizer_unique',
            'idx_settlement_policies_active_tier_unique',
            'idx_payout_calculations_current_unique',
        ] as $index) {
            try {
                DB::statement('DROP INDEX IF EXISTS ' . $index);
            } catch (Throwable) {
            }
        }
        $this->dropAppendOnlyTriggers($driver, itemsOnly: true);
    }

    private function buildIdMaps(array $rows): void
    {
        foreach ($rows['settlement_policies'] as $r) {
            $this->policyMap[(string) $r['id']] = $this->uuidOrNew($r['id']);
        }
        foreach ($rows['payouts'] as $r) {
            $this->payoutMap[(string) $r['id']] = $this->uuidOrNew($r['id']);
        }
        foreach ($rows['payout_calculations'] as $r) {
            $this->calculationMap[(string) $r['id']] = $this->uuidOrNew($r['id']);
        }
    }

    private function uuidOrNew($id): string
    {
        return is_string($id) && Str::isUuid($id) ? $id : (string) Str::uuid();
    }

    private function mapId(array $map, $id): ?string
    {
        if ($id === null || $id === '') {
            return null;
        }
        return $map[(string) $id] ?? (is_string($id) && Str::isUuid($id) ? $id : null);
    }

    /** Organizers/events are bigint PKs on every driver. */
    private function bigintOrNull($id): ?int
    {
        return is_numeric($id) ? (int) $id : null;
    }

    private function uuidOrNull($id): ?string
    {
        return is_string($id) && Str::isUuid($id) ? $id : null;
    }

    private function disableForeignKeys(string $driver): void
    {
        match ($driver) {
            'sqlite' => DB::statement('PRAGMA foreign_keys = OFF'),
            'mysql' => DB::statement('SET FOREIGN_KEY_CHECKS = 0'),
            default => $this->dropReferencingForeignKeys(),
        };
    }

    private function enableForeignKeys(string $driver): void
    {
        match ($driver) {
            'sqlite' => DB::statement('PRAGMA foreign_keys = ON'),
            'mysql' => DB::statement('SET FOREIGN_KEY_CHECKS = 1'),
            default => null,
        };
    }

    /** Postgres: drop FKs from other tables referencing the ledger. */
    private function dropReferencingForeignKeys(): void
    {
        $constraints = DB::select(
            "SELECT tc.table_name, tc.constraint_name
             FROM information_schema.table_constraints tc
             JOIN information_schema.constraint_column_usage ccu
               ON tc.constraint_name = ccu.constraint_name
             WHERE tc.constraint_type = 'FOREIGN KEY'
               AND ccu.table_name IN ('payouts','settlement_policies','payout_calculations','payout_calculation_items')
               AND tc.table_name NOT IN ('payouts','settlement_policies','payout_calculations','payout_calculation_items')"
        );
        foreach ($constraints as $c) {
            DB::statement("ALTER TABLE \"{$c->table_name}\" DROP CONSTRAINT IF EXISTS \"{$c->constraint_name}\"");
        }
    }

    private function createTargetTables(): void
    {
        Schema::create('settlement_policies', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->string('organizer_tier')->default('standard');
            $t->unsignedBigInteger('organizer_id')->nullable();
            $t->decimal('platform_commission_percentage', 8, 2)->default(0);
            $t->decimal('processing_fee_percentage', 8, 2)->default(0);
            $t->string('payout_frequency')->default('weekly');
            $t->decimal('minimum_payout_threshold', 15, 2)->default(0);
            $t->unsignedInteger('payout_hold_days')->default(0);
            $t->boolean('requires_approval')->default(true);
            $t->decimal('auto_approve_threshold', 15, 2)->nullable();
            $t->unsignedInteger('max_retries')->default(3);
            $t->decimal('retry_backoff_multiplier', 8, 3)->default(2);
            $t->decimal('tax_withholding_percentage', 8, 2)->nullable();
            $t->json('allowed_payout_methods')->nullable();
            $t->boolean('is_active')->default(true);
            $t->timestamps();
            if (($this->tableExistsCache['organizers'] ?? false)) {
                $t->foreign('organizer_id')->references('id')->on('organizers')->nullOnDelete();
            }
            $t->index(['organizer_id', 'is_active']);
            $t->index(['organizer_tier', 'is_active']);
        });

        Schema::create('payouts', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->unsignedBigInteger('organizer_id')->nullable();
            $t->uuid('settlement_policy_id')->nullable();
            $t->dateTime('settlement_period_start_date');
            $t->dateTime('settlement_period_end_date');
            $t->decimal('gross_revenue', 15, 2)->default(0);
            $t->decimal('refunds_deducted', 15, 2)->default(0);
            $t->decimal('net_revenue', 15, 2)->default(0);
            $t->decimal('platform_commission_percentage', 8, 2)->default(0);
            $t->decimal('platform_commission_amount', 15, 2)->default(0);
            $t->decimal('processing_fee_percentage', 8, 2)->default(0);
            $t->decimal('processing_fee_amount', 15, 2)->default(0);
            $t->decimal('tax_withholding_percentage', 8, 2)->nullable();
            $t->decimal('tax_withholding_amount', 15, 2)->nullable();
            $t->decimal('payout_amount', 15, 2)->default(0);
            $t->string('currency', 3)->default('NGN');
            $t->string('payout_method')->default('bank_transfer');
            $t->unsignedBigInteger('payout_method_id')->nullable();
            $t->json('payout_method_details')->nullable();
            $t->string('payment_gateway_payout_id')->nullable();
            $t->json('payment_gateway_response')->nullable();
            $t->json('policy_snapshot')->nullable();
            $t->string('idempotency_key')->nullable();
            $t->string('status')->default('pending');
            $t->dateTime('calculated_at')->nullable();
            $t->uuid('initiated_by')->nullable();
            $t->uuid('approved_by')->nullable();
            $t->dateTime('approved_at')->nullable();
            $t->dateTime('processing_started_at')->nullable();
            $t->dateTime('completed_at')->nullable();
            $t->dateTime('cancelled_at')->nullable();
            $t->text('failure_reason')->nullable();
            $t->unsignedInteger('retry_count')->default(0);
            $t->dateTime('next_retry_at')->nullable();
            $t->softDeletes();
            $t->timestamps();
            if (($this->tableExistsCache['organizers'] ?? false)) {
                $t->foreign('organizer_id')->references('id')->on('organizers')->nullOnDelete();
            }
            $t->foreign('settlement_policy_id')->references('id')->on('settlement_policies')->nullOnDelete();
            if (($this->tableExistsCache['organizer_payout_methods'] ?? false)) {
                $t->foreign('payout_method_id')->references('id')->on('organizer_payout_methods')->nullOnDelete();
            }
            if (($this->tableExistsCache['users'] ?? false)) {
                $t->foreign('initiated_by')->references('id')->on('users')->nullOnDelete();
                $t->foreign('approved_by')->references('id')->on('users')->nullOnDelete();
            }
            $t->index(['organizer_id', 'status', 'created_at']);
            $t->index(['status', 'next_retry_at']);
            $t->index('settlement_period_start_date');
            $t->unique('payment_gateway_payout_id');
            $t->unique('idempotency_key');
        });

        Schema::create('payout_calculations', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->uuid('payout_id');
            $t->unsignedBigInteger('organizer_id')->nullable();
            $t->dateTime('settlement_period_start_date')->nullable();
            $t->dateTime('settlement_period_end_date')->nullable();
            $t->json('event_ids')->nullable();
            $t->json('order_ids')->nullable();
            $t->json('refund_request_ids')->nullable();
            $t->unsignedInteger('total_order_count')->default(0);
            $t->unsignedInteger('total_tickets_sold')->default(0);
            $t->unsignedInteger('total_refunds_processed')->default(0);
            $t->json('calculation_details')->nullable();
            $t->dateTime('calculated_at')->nullable();
            $t->string('calculated_by')->nullable();
            $t->uuid('calculated_by_user_id')->nullable();
            $t->uuid('supersedes_id')->nullable();
            $t->boolean('is_current')->default(true);
            $t->timestamps();
            $t->foreign('payout_id')->references('id')->on('payouts')->cascadeOnDelete();
            if (($this->tableExistsCache['organizers'] ?? false)) {
                $t->foreign('organizer_id')->references('id')->on('organizers')->nullOnDelete();
            }
            if (($this->tableExistsCache['users'] ?? false)) {
                $t->foreign('calculated_by_user_id')->references('id')->on('users')->nullOnDelete();
            }
            $t->index('payout_id');
            $t->index('organizer_id');
        });

        Schema::create('payout_calculation_items', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->uuid('payout_calculation_id');
            $t->unsignedBigInteger('event_id')->nullable();
            $t->uuid('order_id')->nullable();
            $t->uuid('refund_request_id')->nullable();
            $t->decimal('gross_amount', 15, 2)->default(0);
            $t->decimal('commission_amount', 15, 2)->default(0);
            $t->decimal('processing_fee_amount', 15, 2)->default(0);
            $t->decimal('tax_withholding_amount', 15, 2)->default(0);
            $t->decimal('net_amount', 15, 2)->default(0);
            $t->json('item_details')->nullable();
            $t->timestamps();
            $t->foreign('payout_calculation_id')->references('id')->on('payout_calculations')->cascadeOnDelete();
            if (($this->tableExistsCache['events'] ?? false)) {
                $t->foreign('event_id')->references('id')->on('events')->nullOnDelete();
            }
            if (($this->tableExistsCache['orders'] ?? false)) {
                $t->foreign('order_id')->references('id')->on('orders')->nullOnDelete();
            }
            if (($this->tableExistsCache['refund_requests'] ?? false)) {
                $t->foreign('refund_request_id')->references('id')->on('refund_requests')->nullOnDelete();
            }
            $t->index('payout_calculation_id');
            $t->index('event_id');
            $t->index('order_id');
            $t->index('refund_request_id');
        });
    }

    private function fkBigint(mixed $value, string $table): ?int
    {
        $id = $this->bigintOrNull($value);
        if ($id === null || $this->existingIds[$table] === null) {
            return $id;
        }
        return isset($this->existingIds[$table][(string) $id]) ? $id : null;
    }

    private function fkUuid(mixed $value, string $table): ?string
    {
        $id = $this->uuidOrNull($value);
        if ($id === null || $this->existingIds[$table] === null) {
            return $id;
        }
        return isset($this->existingIds[$table][$id]) ? $id : null;
    }

    private function insertRows(array $rows): void
    {
        $now = now()->format('Y-m-d H:i:s');

        // Policies: deactivate later duplicates of an active slot.
        $seenOrganizer = $seenTier = [];
        $policies = [];
        foreach ($rows['settlement_policies'] as $r) {
            $organizerId = $this->fkBigint($r['organizer_id'] ?? null, 'organizers');
            $tier = $r['organizer_tier'] ?? 'standard';
            $active = filter_var($r['is_active'] ?? true, FILTER_VALIDATE_BOOLEAN);
            if ($active && $organizerId !== null) {
                if (isset($seenOrganizer[$organizerId])) {
                    $active = false;
                }
                $seenOrganizer[$organizerId] = true;
            }
            if ($active && $organizerId === null) {
                if (isset($seenTier[$tier])) {
                    $active = false;
                }
                $seenTier[$tier] = true;
            }
            $policies[] = [
                'id' => $this->policyMap[(string) $r['id']],
                'organizer_tier' => $tier,
                'organizer_id' => $organizerId,
                'platform_commission_percentage' => $r['platform_commission_percentage'] ?? $r['platform_fee_percentage'] ?? 0,
                'processing_fee_percentage' => $r['processing_fee_percentage'] ?? 0,
                'payout_frequency' => $r['payout_frequency'] ?? 'weekly',
                'minimum_payout_threshold' => $r['minimum_payout_threshold'] ?? $r['minimum_payout_amount'] ?? 0,
                'payout_hold_days' => $r['payout_hold_days'] ?? 0,
                'requires_approval' => filter_var($r['requires_approval'] ?? true, FILTER_VALIDATE_BOOLEAN),
                'auto_approve_threshold' => $r['auto_approve_threshold'] ?? null,
                'max_retries' => $r['max_retries'] ?? 3,
                'retry_backoff_multiplier' => $r['retry_backoff_multiplier'] ?? 2,
                'tax_withholding_percentage' => $r['tax_withholding_percentage'] ?? null,
                'allowed_payout_methods' => $this->jsonOrNull($r['allowed_payout_methods'] ?? $r['payment_methods'] ?? null),
                'is_active' => $active,
                'created_at' => $r['created_at'] ?? $now,
                'updated_at' => $r['updated_at'] ?? $now,
            ];
        }
        $this->insertChunked('settlement_policies', $policies);

        // Payouts: cancel later duplicate organizer+period rows, null
        // duplicate gateway/idempotency keys.
        $validStatuses = ['pending', 'calculated', 'approved', 'processing', 'completed', 'failed', 'cancelled'];
        $seenPeriod = $seenGateway = $seenIdempotency = [];
        $payouts = [];
        foreach ($rows['payouts'] as $r) {
            $organizerId = $this->fkBigint($r['organizer_id'] ?? null, 'organizers');
            $start = $r['settlement_period_start_date'] ?? $r['created_at'] ?? $now;
            $end = $r['settlement_period_end_date'] ?? $r['created_at'] ?? $now;
            $status = in_array($r['status'] ?? '', $validStatuses, true) ? $r['status'] : 'pending';
            $deletedAt = $r['deleted_at'] ?? null;
            if ($organizerId !== null && $deletedAt === null && $status !== 'cancelled') {
                $key = $organizerId . '|' . $start . '|' . $end;
                if (isset($seenPeriod[$key])) {
                    $status = 'cancelled';
                }
                $seenPeriod[$key] = true;
            }
            $gatewayId = $r['payment_gateway_payout_id'] ?? $r['transaction_id'] ?? null;
            if ($gatewayId !== null && isset($seenGateway[$gatewayId])) {
                $gatewayId = null;
            }
            if ($gatewayId !== null) {
                $seenGateway[$gatewayId] = true;
            }
            $idempotency = $r['idempotency_key'] ?? null;
            if ($idempotency !== null && isset($seenIdempotency[$idempotency])) {
                $idempotency = null;
            }
            if ($idempotency !== null) {
                $seenIdempotency[$idempotency] = true;
            }
            $amount = $r['payout_amount'] ?? $r['amount'] ?? 0;
            $payouts[] = [
                'id' => $this->payoutMap[(string) $r['id']],
                'organizer_id' => $organizerId,
                'settlement_policy_id' => $this->mapId($this->policyMap, $r['settlement_policy_id'] ?? null),
                'settlement_period_start_date' => $start,
                'settlement_period_end_date' => $end,
                'gross_revenue' => $r['gross_revenue'] ?? $amount,
                'refunds_deducted' => $r['refunds_deducted'] ?? 0,
                'net_revenue' => $r['net_revenue'] ?? $amount,
                'platform_commission_percentage' => $r['platform_commission_percentage'] ?? 0,
                'platform_commission_amount' => $r['platform_commission_amount'] ?? 0,
                'processing_fee_percentage' => $r['processing_fee_percentage'] ?? 0,
                'processing_fee_amount' => $r['processing_fee_amount'] ?? 0,
                'tax_withholding_percentage' => $r['tax_withholding_percentage'] ?? null,
                'tax_withholding_amount' => $r['tax_withholding_amount'] ?? null,
                'payout_amount' => $amount,
                'currency' => $r['currency'] ?? 'NGN',
                'payout_method' => $r['payout_method'] ?? 'bank_transfer',
                'payout_method_id' => $this->fkBigint($r['payout_method_id'] ?? null, 'organizer_payout_methods'),
                'payout_method_details' => $this->jsonOrNull($r['payout_method_details'] ?? null),
                'payment_gateway_payout_id' => $gatewayId,
                'payment_gateway_response' => $this->jsonOrNull($r['payment_gateway_response'] ?? null),
                'policy_snapshot' => $this->jsonOrNull($r['policy_snapshot'] ?? null),
                'idempotency_key' => $idempotency,
                'status' => $status,
                'calculated_at' => $r['calculated_at'] ?? null,
                'initiated_by' => $this->fkUuid($r['initiated_by'] ?? null, 'users'),
                'approved_by' => $this->fkUuid($r['approved_by'] ?? $r['processed_by'] ?? null, 'users'),
                'approved_at' => $r['approved_at'] ?? null,
                'processing_started_at' => $r['processing_started_at'] ?? null,
                'completed_at' => $r['completed_at'] ?? null,
                'cancelled_at' => $r['cancelled_at'] ?? ($status === 'cancelled' ? $now : null),
                'failure_reason' => $r['failure_reason'] ?? $r['notes'] ?? null,
                'retry_count' => $r['retry_count'] ?? 0,
                'next_retry_at' => $r['next_retry_at'] ?? null,
                'deleted_at' => $deletedAt,
                'created_at' => $r['created_at'] ?? $now,
                'updated_at' => $r['updated_at'] ?? $now,
            ];
        }
        $this->insertChunked('payouts', $payouts);

        // Calculations: latest per payout is current, earlier ones are
        // superseded (chain via supersedes_id on the current row).
        $byPayout = [];
        foreach ($rows['payout_calculations'] as $r) {
            $payoutId = $this->mapId($this->payoutMap, $r['payout_id'] ?? null);
            if ($payoutId !== null) {
                $byPayout[$payoutId][] = $r;
            }
        }
        $calculations = [];
        foreach ($byPayout as $payoutId => $group) {
            $lastIndex = count($group) - 1;
            foreach ($group as $i => $r) {
                $isCurrent = array_key_exists('is_current', $r)
                    ? filter_var($r['is_current'], FILTER_VALIDATE_BOOLEAN)
                    : $i === $lastIndex;
                $calculations[] = [
                    'id' => $this->calculationMap[(string) $r['id']],
                    'payout_id' => $payoutId,
                    'organizer_id' => $this->fkBigint($r['organizer_id'] ?? null, 'organizers'),
                    'settlement_period_start_date' => $r['settlement_period_start_date'] ?? null,
                    'settlement_period_end_date' => $r['settlement_period_end_date'] ?? null,
                    'event_ids' => $this->jsonOrNull($r['event_ids'] ?? null),
                    'order_ids' => $this->jsonOrNull($r['order_ids'] ?? null),
                    'refund_request_ids' => $this->jsonOrNull($r['refund_request_ids'] ?? null),
                    'total_order_count' => $r['total_order_count'] ?? 0,
                    'total_tickets_sold' => $r['total_tickets_sold'] ?? 0,
                    'total_refunds_processed' => $r['total_refunds_processed'] ?? 0,
                    'calculation_details' => $this->jsonOrNull($r['calculation_details'] ?? null),
                    'calculated_at' => $r['calculated_at'] ?? $r['created_at'] ?? $now,
                    'calculated_by' => $r['calculated_by'] ?? null,
                    'calculated_by_user_id' => $this->fkUuid($r['calculated_by_user_id'] ?? null, 'users'),
                    'supersedes_id' => $this->mapId($this->calculationMap, $r['supersedes_id'] ?? null)
                        ?? ($i === $lastIndex && $i > 0 ? $this->calculationMap[(string) $group[$i - 1]['id']] : null),
                    'is_current' => $isCurrent,
                    'created_at' => $r['created_at'] ?? $now,
                    'updated_at' => $r['updated_at'] ?? $r['created_at'] ?? $now,
                ];
            }
        }
        // If legacy data had multiple is_current, keep only the last.
        $seenCurrent = [];
        foreach (array_reverse($calculations, true) as $i => $c) {
            if ($c['is_current'] && isset($seenCurrent[$c['payout_id']])) {
                $calculations[$i]['is_current'] = false;
            }
            if ($c['is_current']) {
                $seenCurrent[$c['payout_id']] = true;
            }
        }
        $this->insertChunked('payout_calculations', $calculations);

        $items = [];
        foreach ($rows['payout_calculation_items'] as $r) {
            $calculationId = $this->mapId($this->calculationMap, $r['payout_calculation_id'] ?? null);
            if ($calculationId === null) {
                continue;
            }
            $items[] = [
                'id' => $this->uuidOrNew($r['id']),
                'payout_calculation_id' => $calculationId,
                'event_id' => $this->fkBigint($r['event_id'] ?? null, 'events'),
                'order_id' => $this->fkUuid($r['order_id'] ?? null, 'orders'),
                'refund_request_id' => $this->fkUuid($r['refund_request_id'] ?? null, 'refund_requests'),
                'gross_amount' => $r['gross_amount'] ?? 0,
                'commission_amount' => $r['commission_amount'] ?? 0,
                'processing_fee_amount' => $r['processing_fee_amount'] ?? 0,
                'tax_withholding_amount' => $r['tax_withholding_amount'] ?? 0,
                'net_amount' => $r['net_amount'] ?? 0,
                'item_details' => $this->jsonOrNull($r['item_details'] ?? null),
                'created_at' => $r['created_at'] ?? $now,
                'updated_at' => $r['updated_at'] ?? $now,
            ];
        }
        $this->insertChunked('payout_calculation_items', $items);
    }

    private function jsonOrNull($value): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }
        if (is_array($value)) {
            return json_encode($value);
        }
        return is_string($value) && json_decode($value) !== null ? $value : json_encode($value);
    }

    private function insertChunked(string $table, array $rows): void
    {
        foreach (array_chunk($rows, 200) as $chunk) {
            DB::table($table)->insert($chunk);
        }
    }

    private function createUniquesAndIndexes(string $driver): void
    {
        if ($driver === 'mysql') {
            DB::statement("ALTER TABLE payouts ADD COLUMN active_period_key VARCHAR(191) GENERATED ALWAYS AS (CASE WHEN deleted_at IS NULL AND status <> 'cancelled' AND organizer_id IS NOT NULL THEN CONCAT(organizer_id, '|', settlement_period_start_date, '|', settlement_period_end_date) END) STORED");
            DB::statement('CREATE UNIQUE INDEX idx_payouts_active_period_unique ON payouts (active_period_key)');
            DB::statement('ALTER TABLE settlement_policies ADD COLUMN active_organizer_key BIGINT GENERATED ALWAYS AS (CASE WHEN is_active = 1 AND organizer_id IS NOT NULL THEN organizer_id END) STORED');
            DB::statement('CREATE UNIQUE INDEX idx_settlement_policies_active_organizer_unique ON settlement_policies (active_organizer_key)');
            DB::statement("ALTER TABLE settlement_policies ADD COLUMN active_tier_key VARCHAR(191) GENERATED ALWAYS AS (CASE WHEN is_active = 1 AND organizer_id IS NULL THEN organizer_tier END) STORED");
            DB::statement('CREATE UNIQUE INDEX idx_settlement_policies_active_tier_unique ON settlement_policies (active_tier_key)');
            DB::statement('ALTER TABLE payout_calculations ADD COLUMN current_payout_key CHAR(36) GENERATED ALWAYS AS (CASE WHEN is_current = 1 THEN payout_id END) STORED');
            DB::statement('CREATE UNIQUE INDEX idx_payout_calculations_current_unique ON payout_calculations (current_payout_key)');
            try {
                DB::statement("ALTER TABLE payouts ADD CONSTRAINT payouts_status_check CHECK (status IN ('pending','calculated','approved','processing','completed','failed','cancelled'))");
            } catch (Throwable) {
            }
            return;
        }

        DB::statement("CREATE UNIQUE INDEX IF NOT EXISTS idx_payouts_active_period_unique ON payouts (organizer_id, settlement_period_start_date, settlement_period_end_date) WHERE deleted_at IS NULL AND status <> 'cancelled' AND organizer_id IS NOT NULL");
        DB::statement('CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_policies_active_organizer_unique ON settlement_policies (organizer_id) WHERE is_active AND organizer_id IS NOT NULL');
        DB::statement('CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_policies_active_tier_unique ON settlement_policies (organizer_tier) WHERE is_active AND organizer_id IS NULL');
        DB::statement('CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_calculations_current_unique ON payout_calculations (payout_id) WHERE is_current');

        if ($driver === 'pgsql') {
            $exists = DB::selectOne("SELECT 1 FROM pg_constraint WHERE conname = 'payouts_status_check'");
            if (!$exists) {
                DB::statement("ALTER TABLE payouts ADD CONSTRAINT payouts_status_check CHECK (status IN ('pending','calculated','approved','processing','completed','failed','cancelled'))");
            }
        }
    }

    private function dropAppendOnlyTriggers(string $driver, bool $itemsOnly = false): void
    {
        $tables = $itemsOnly ? ['payout_calculation_items'] : ['payout_calculations', 'payout_calculation_items'];
        foreach ($tables as $table) {
            // DROP TRIGGER ... ON <missing table> errors on Postgres;
            // swallowing it inside the rebuild transaction would abort
            // the transaction (25P02 on the next statement). Check the
            // pre-transaction snapshot instead of catching.
            if ($driver === 'pgsql' && ! ($this->tableExistsCache[$table] ?? false)) {
                continue;
            }
            foreach (['update', 'delete'] as $op) {
                $name = "trg_{$table}_prevent_{$op}";
                if ($driver === 'pgsql') {
                    DB::statement("DROP TRIGGER IF EXISTS {$name} ON {$table}");
                } else {
                    DB::statement("DROP TRIGGER IF EXISTS {$name}");
                }
            }
        }
    }

    private function createAppendOnlyTriggers(string $driver): void
    {
        foreach (['payout_calculations', 'payout_calculation_items'] as $table) {
            if ($driver === 'sqlite') {
                DB::statement("CREATE TRIGGER IF NOT EXISTS trg_{$table}_prevent_update BEFORE UPDATE ON {$table} FOR EACH ROW BEGIN SELECT RAISE(ABORT, '{$table} is append-only'); END");
                DB::statement("CREATE TRIGGER IF NOT EXISTS trg_{$table}_prevent_delete BEFORE DELETE ON {$table} FOR EACH ROW BEGIN SELECT RAISE(ABORT, '{$table} is append-only'); END");
            } elseif ($driver === 'mysql') {
                DB::statement("DROP TRIGGER IF EXISTS trg_{$table}_prevent_update");
                DB::statement("DROP TRIGGER IF EXISTS trg_{$table}_prevent_delete");
                DB::statement("CREATE TRIGGER trg_{$table}_prevent_update BEFORE UPDATE ON {$table} FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '{$table} is append-only'; END");
                DB::statement("CREATE TRIGGER trg_{$table}_prevent_delete BEFORE DELETE ON {$table} FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '{$table} is append-only'; END");
            } else {
                DB::statement("CREATE OR REPLACE FUNCTION trg_{$table}_prevent_change() RETURNS trigger LANGUAGE plpgsql AS \$\$ BEGIN RAISE EXCEPTION '{$table} is append-only'; RETURN NEW; END; \$\$");
                DB::statement("DROP TRIGGER IF EXISTS trg_{$table}_prevent_update ON {$table}");
                DB::statement("DROP TRIGGER IF EXISTS trg_{$table}_prevent_delete ON {$table}");
                DB::statement("CREATE TRIGGER trg_{$table}_prevent_update BEFORE UPDATE ON {$table} FOR EACH ROW EXECUTE FUNCTION trg_{$table}_prevent_change()");
                DB::statement("CREATE TRIGGER trg_{$table}_prevent_delete BEFORE DELETE ON {$table} FOR EACH ROW EXECUTE FUNCTION trg_{$table}_prevent_change()");
            }
        }
    }

    /** Transfer execution table: attempt tracking + settlement FK. */
    private function fixOrganizerPayouts(string $driver, array $state): void
    {
        if (! ($this->tableExistsCache['organizer_payouts'] ?? false)) {
            return;
        }
        if (! ($state['has_attempt_count'] ?? false)) {
            Schema::table('organizer_payouts', function (Blueprint $t) {
                $t->unsignedInteger('attempt_count')->default(0);
                $t->dateTime('last_attempt_at')->nullable();
            });
        }
        // Remap settlement links through the payout id map; null orphans.
        if ($state['has_settlement_id'] ?? false) {
            foreach ($state['rows'] as $row) {
                $mapped = $this->mapId($this->payoutMap, $row['settlement_id']);
                $exists = $mapped !== null && DB::table('payouts')->where('id', $mapped)->exists();
                DB::table('organizer_payouts')->where('id', $row['id'])
                    ->update(['settlement_id' => $exists ? $mapped : null]);
            }
            if ($driver === 'pgsql') {
                // No try/catch here: inside the rebuild transaction a
                // swallowed failure aborts it (25P02). The pre-transaction
                // snapshot says whether each statement is needed. Values
                // were just remapped to uuid-or-null, so the cast is safe.
                if (($state['settlement_id_type'] ?? null) !== 'uuid') {
                    DB::statement('ALTER TABLE organizer_payouts ALTER COLUMN settlement_id TYPE uuid USING settlement_id::uuid');
                }
                if (! ($state['settlement_fk_exists'] ?? false)) {
                    DB::statement('ALTER TABLE organizer_payouts ADD CONSTRAINT organizer_payouts_settlement_id_foreign FOREIGN KEY (settlement_id) REFERENCES payouts(id) ON DELETE SET NULL');
                }
            }
        }
    }

    /**
     * Guarded introspection (favorites pattern, 2026-12-17 prod):
     * on managed Postgres an introspection statement can fail; that
     * must not abort the migration — fall back to pg_catalog /
     * information_schema, then to "absent" so guarded DDL proceeds
     * and any real collision fails loudly with its root error.
     */
    private function tableExists(string $table): bool
    {
        try {
            return Schema::hasTable($table);
        } catch (\Throwable) {
            try {
                return DB::selectOne(
                    'SELECT 1 AS x FROM pg_catalog.pg_tables WHERE schemaname = current_schema() AND tablename = ?',
                    [$table]
                ) !== null;
            } catch (\Throwable) {
                return false;
            }
        }
    }

    private function columnExists(string $table, string $column): bool
    {
        try {
            return Schema::hasColumn($table, $column);
        } catch (\Throwable) {
            try {
                return DB::selectOne(
                    'SELECT 1 AS x FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
                    [$table, $column]
                ) !== null;
            } catch (\Throwable) {
                return false;
            }
        }
    }

    private function columnType(string $table, string $column): ?string
    {
        if (DB::getDriverName() !== 'pgsql') {
            return null;
        }
        try {
            return DB::selectOne(
                'SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
                [$table, $column]
            )?->data_type;
        } catch (\Throwable) {
            return null;
        }
    }

    private function constraintExists(string $constraint): bool
    {
        if (DB::getDriverName() !== 'pgsql') {
            return false;
        }
        try {
            return DB::selectOne(
                'SELECT 1 AS x FROM pg_constraint WHERE conname = ?',
                [$constraint]
            ) !== null;
        } catch (\Throwable) {
            return false;
        }
    }

};
