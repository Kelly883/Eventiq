<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PaymentMethod hardening + saved-method charging.
 *
 * - Token uniqueness becomes partial (active rows only) so a soft-deleted
 *   method can be re-added; one-default-per-(user,gateway) becomes a
 *   partial unique index (existing duplicates deduped, newest wins).
 * - Chargeable secret lives in authorization_token (encrypted cast on the
 *   model, hidden); gateway_payment_method_id stays a non-secret id.
 * - Existing PAN/CVC-shaped values in details/last_four are redacted
 *   in place. IRREVERSIBLE by design: card secrets must never be at rest.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('payment_methods')) {
            $columns = [
                'status' => fn (Blueprint $t) => $t->string('status')->default('active'),
                'reusable' => fn (Blueprint $t) => $t->boolean('reusable')->default(false),
                'authorization_token' => fn (Blueprint $t) => $t->text('authorization_token')->nullable(),
                'last_used_at' => fn (Blueprint $t) => $t->timestamp('last_used_at')->nullable(),
                'fingerprint' => fn (Blueprint $t) => $t->string('fingerprint')->nullable(),
                'bin' => fn (Blueprint $t) => $t->string('bin', 8)->nullable(),
                'country' => fn (Blueprint $t) => $t->string('country', 2)->nullable(),
                'currency' => fn (Blueprint $t) => $t->string('currency', 3)->nullable(),
                'card_type' => fn (Blueprint $t) => $t->string('card_type')->nullable(),
                'bank_code' => fn (Blueprint $t) => $t->string('bank_code')->nullable(),
                'mandate_reference' => fn (Blueprint $t) => $t->string('mandate_reference')->nullable(),
                'verification_status' => fn (Blueprint $t) => $t->string('verification_status')->nullable(),
            ];
            foreach ($columns as $name => $definition) {
                if (! Schema::hasColumn('payment_methods', $name)) {
                    Schema::table('payment_methods', $definition);
                }
            }

            DB::table('payment_methods')->whereNull('status')->update(['status' => 'active']);
            $this->scrubCardSecrets();
            $this->dedupeDefaults();
            $this->replaceTokenUnique();
            $this->addDefaultUnique();
        }

        if (Schema::hasTable('orders') && ! Schema::hasColumn('orders', 'save_payment_method')) {
            Schema::table('orders', function (Blueprint $table) {
                $table->boolean('save_payment_method')->default(false);
            });
        }

        // Saved-method charges may exist without an order.
        if (Schema::hasTable('payments') && Schema::hasColumn('payments', 'order_id')) {
            Schema::table('payments', function (Blueprint $table) {
                $table->uuid('order_id')->nullable()->change();
            });
        }

        foreach (['payments', 'transactions'] as $table) {
            if (Schema::hasTable($table) && ! Schema::hasColumn($table, 'payment_method_id')) {
                Schema::table($table, function (Blueprint $t) {
                    $t->uuid('payment_method_id')->nullable()->index();
                });
            }
        }

        // Requires-action state for saved-method charges: which customer
        // action the gateway is waiting on (send_otp/send_pin/send_phone/
        // send_birthday/open_url/pending) and how many submits were tried.
        // The OTP/PIN value itself is never stored.
        if (Schema::hasTable('payments')) {
            if (! Schema::hasColumn('payments', 'action_type')) {
                Schema::table('payments', fn (Blueprint $t) => $t->string('action_type', 32)->nullable());
            }
            if (! Schema::hasColumn('payments', 'action_attempts')) {
                Schema::table('payments', fn (Blueprint $t) => $t->unsignedSmallInteger('action_attempts')->default(0));
            }
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('payment_methods')) {
            foreach (['idx_pm_user_gateway_token_active', 'idx_pm_one_default_per_gateway'] as $index) {
                $this->dropIndex($index);
            }
            $drop = array_values(array_filter(
                ['status', 'reusable', 'authorization_token', 'last_used_at', 'fingerprint', 'bin', 'country', 'currency', 'card_type', 'bank_code', 'mandate_reference', 'verification_status'],
                fn ($c) => Schema::hasColumn('payment_methods', $c)
            ));
            if ($drop) {
                Schema::table('payment_methods', fn (Blueprint $t) => $t->dropColumn($drop));
            }
            // Best effort: restoring the original non-partial unique can
            // fail if soft-deleted duplicates were re-added meanwhile.
            try {
                Schema::table('payment_methods', function (Blueprint $t) {
                    $t->unique(['user_id', 'gateway', 'gateway_payment_method_id']);
                });
            } catch (\Throwable) {
            }
        }

        if (Schema::hasTable('orders') && Schema::hasColumn('orders', 'save_payment_method')) {
            Schema::table('orders', fn (Blueprint $t) => $t->dropColumn('save_payment_method'));
        }

        if (Schema::hasTable('payments')) {
            $drop = array_values(array_filter(
                ['action_type', 'action_attempts'],
                fn ($c) => Schema::hasColumn('payments', $c)
            ));
            if ($drop) {
                Schema::table('payments', fn (Blueprint $t) => $t->dropColumn($drop));
            }
        }
    }

    private function scrubCardSecrets(): void
    {
        DB::table('payment_methods')->orderBy('id')->chunkById(200, function ($rows) {
            foreach ($rows as $row) {
                $updates = [];

                if ($row->last_four !== null && ! preg_match('/^\d{4}$/', (string) $row->last_four)) {
                    $digits = preg_replace('/\D/', '', (string) $row->last_four);
                    $updates['last_four'] = strlen($digits) >= 4 ? substr($digits, -4) : null;
                }

                if (! empty($row->details)) {
                    $details = json_decode($row->details, true);
                    if (is_array($details)) {
                        $scrubbed = $this->scrubValue($details);
                        if ($scrubbed !== $details) {
                            $updates['details'] = json_encode($scrubbed);
                        }
                    }
                }

                if ($updates) {
                    DB::table('payment_methods')->where('id', $row->id)->update($updates);
                }
            }
        });
    }

    private function scrubValue(mixed $value, ?string $key = null): mixed
    {
        if ($key !== null && preg_match('/^(cvc|cvv|card_?number|pan|cardnumber)$/i', $key)) {
            return '[redacted]';
        }
        if (is_array($value)) {
            $out = [];
            foreach ($value as $k => $v) {
                $out[$k] = $this->scrubValue($v, is_string($k) ? $k : null);
            }

            return $out;
        }
        if (is_string($value)) {
            $digits = preg_replace('/[\s-]/', '', $value);
            if (preg_match('/^\d{13,19}$/', $digits)) {
                return '[redacted]';
            }
        }

        return $value;
    }

    private function dedupeDefaults(): void
    {
        $groups = DB::table('payment_methods')
            ->where('is_default', true)->whereNull('deleted_at')
            ->select('user_id', 'gateway')->groupBy('user_id', 'gateway')
            ->havingRaw('COUNT(*) > 1')->get();

        foreach ($groups as $group) {
            $keep = DB::table('payment_methods')
                ->where('user_id', $group->user_id)->where('gateway', $group->gateway)
                ->where('is_default', true)->whereNull('deleted_at')
                ->orderByDesc('updated_at')->orderByDesc('created_at')->value('id');
            DB::table('payment_methods')
                ->where('user_id', $group->user_id)->where('gateway', $group->gateway)
                ->where('is_default', true)->whereNull('deleted_at')
                ->where('id', '!=', $keep)
                ->update(['is_default' => false]);
        }
    }

    private function replaceTokenUnique(): void
    {
        // Original non-partial unique from the create migration.
        $this->dropIndex('payment_methods_user_id_gateway_gateway_payment_method_id_unique');

        $driver = DB::getDriverName();
        if ($driver === 'mysql') {
            // MySQL has no partial indexes; deleted_at in the key lets a
            // soft-deleted token be re-added (app restore flow is primary).
            $this->createIndex('CREATE UNIQUE INDEX idx_pm_user_gateway_token_active ON payment_methods (user_id, gateway, gateway_payment_method_id, deleted_at)');
        } else {
            $this->createIndex('CREATE UNIQUE INDEX IF NOT EXISTS idx_pm_user_gateway_token_active ON payment_methods (user_id, gateway, gateway_payment_method_id) WHERE deleted_at IS NULL');
        }
    }

    private function addDefaultUnique(): void
    {
        $driver = DB::getDriverName();
        if ($driver === 'pgsql') {
            $this->createIndex('CREATE UNIQUE INDEX IF NOT EXISTS idx_pm_one_default_per_gateway ON payment_methods (user_id, gateway) WHERE is_default = true AND deleted_at IS NULL');
        } elseif ($driver === 'sqlite') {
            $this->createIndex('CREATE UNIQUE INDEX IF NOT EXISTS idx_pm_one_default_per_gateway ON payment_methods (user_id, gateway) WHERE is_default = 1 AND deleted_at IS NULL');
        }
        // MySQL: no partial unique; setDefault() transaction+lock enforces.
    }

    private function createIndex(string $sql): void
    {
        try {
            DB::statement($sql);
        } catch (\Throwable $e) {
            if (! str_contains(strtolower($e->getMessage()), 'already exists')
                && ! str_contains(strtolower($e->getMessage()), 'duplicate key name')) {
                throw $e;
            }
        }
    }

    private function dropIndex(string $index): void
    {
        try {
            if (DB::getDriverName() === 'mysql') {
                DB::statement("DROP INDEX {$index} ON payment_methods");
            } else {
                DB::statement("DROP INDEX IF EXISTS {$index}");
            }
        } catch (\Throwable) {
            // Index may not exist under this name on legacy installs.
        }
    }
};
