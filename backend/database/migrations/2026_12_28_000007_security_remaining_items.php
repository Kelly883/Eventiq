<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Corrective renumber of 2026_12_28_000004_security_remaining_items.
 *
 * Prod 2026-12-28: that migration failed with SQLSTATE 25P02
 * (guest_refund_tokens). It was the only migration in today's
 * batch without $withinTransaction = false, so on Postgres the
 * first failing statement aborted the migration transaction and
 * every later statement surfaced only the masked 25P02, hiding
 * the primary error. Worse, at 000004 its failure blocked the
 * KYC/KYB (000005) and checkout-trigger-repair (000006)
 * migrations queued behind it.
 *
 * This replacement runs last (000007), in autocommit, with each
 * step isolated: a failing step logs its REAL error, the other
 * steps still apply, and the migration then throws so it is not
 * recorded — a rerun resumes, guarded steps skip work already
 * done. If 000004 was ever recorded in an environment, this
 * reruns harmlessly (every step is existence-guarded, including
 * column-level guards for a partially-created table).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $failures = [];
        foreach (['guestRefundTokens', 'twoFactorConfirmedAt', 'cspViolationReports'] as $step) {
            try {
                $this->{$step}();
            } catch (\Throwable $e) {
                Log::error('security_remaining_migration.step_failed', [
                    'step' => $step,
                    'error' => $e->getMessage(),
                ]);
                $failures[] = $step . ': ' . $e->getMessage();
            }
        }
        if ($failures !== []) {
            throw new \RuntimeException(
                'security_remaining_items incomplete (rerun resumes): ' . implode(' | ', $failures)
            );
        }
    }

    private function guestRefundTokens(): void
    {
        if (! Schema::hasTable('guest_refund_tokens')) {
            Schema::create('guest_refund_tokens', function (Blueprint $t) {
                $t->uuid('id')->primary();
                $t->uuid('ticket_id')->index();
                $t->string('email_hash', 64);
                $t->string('token_hash', 64)->unique();
                $t->timestamp('expires_at');
                $t->timestamp('used_at')->nullable();
                $t->timestamps();
            });

            return;
        }
        // Partially-created table from the aborted 000004 attempt.
        $columns = [
            'ticket_id' => fn (Blueprint $t) => $t->uuid('ticket_id')->nullable()->index(),
            'email_hash' => fn (Blueprint $t) => $t->string('email_hash', 64)->nullable(),
            'token_hash' => fn (Blueprint $t) => $t->string('token_hash', 64)->nullable(),
            'expires_at' => fn (Blueprint $t) => $t->timestamp('expires_at')->nullable(),
            'used_at' => fn (Blueprint $t) => $t->timestamp('used_at')->nullable(),
            'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
            'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
        ];
        foreach ($columns as $name => $definition) {
            if (! Schema::hasColumn('guest_refund_tokens', $name)) {
                Schema::table('guest_refund_tokens', $definition);
            }
        }
    }

    private function twoFactorConfirmedAt(): void
    {
        if (Schema::hasTable('users') && ! Schema::hasColumn('users', 'two_factor_confirmed_at')) {
            Schema::table('users', fn (Blueprint $t) => $t->timestamp('two_factor_confirmed_at')->nullable());
        }
    }

    private function cspViolationReports(): void
    {
        if (! Schema::hasTable('csp_violation_reports')) {
            Schema::create('csp_violation_reports', function (Blueprint $t) {
                $t->id();
                $t->string('fingerprint', 64)->unique();
                $t->string('directive')->nullable();
                $t->string('blocked_uri')->nullable();
                $t->string('document_uri')->nullable();
                $t->unsignedBigInteger('hits')->default(1);
                $t->timestamp('last_seen_at')->nullable();
                $t->timestamps();
            });

            return;
        }
        $columns = [
            'fingerprint' => fn (Blueprint $t) => $t->string('fingerprint', 64)->nullable(),
            'directive' => fn (Blueprint $t) => $t->string('directive')->nullable(),
            'blocked_uri' => fn (Blueprint $t) => $t->string('blocked_uri')->nullable(),
            'document_uri' => fn (Blueprint $t) => $t->string('document_uri')->nullable(),
            'hits' => fn (Blueprint $t) => $t->unsignedBigInteger('hits')->default(1),
            'last_seen_at' => fn (Blueprint $t) => $t->timestamp('last_seen_at')->nullable(),
            'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
            'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
        ];
        foreach ($columns as $name => $definition) {
            if (! Schema::hasColumn('csp_violation_reports', $name)) {
                Schema::table('csp_violation_reports', $definition);
            }
        }
    }

    public function down(): void
    {
        foreach (['csp_violation_reports', 'guest_refund_tokens'] as $table) {
            try {
                Schema::dropIfExists($table);
            } catch (\Throwable $e) {
                Log::warning('security_remaining_migration.down_failed', [
                    'table' => $table,
                    'error' => $e->getMessage(),
                ]);
            }
        }
        try {
            if (Schema::hasTable('users') && Schema::hasColumn('users', 'two_factor_confirmed_at')) {
                Schema::table('users', fn (Blueprint $t) => $t->dropColumn('two_factor_confirmed_at'));
            }
        } catch (\Throwable $e) {
            Log::warning('security_remaining_migration.down_failed', [
                'table' => 'users',
                'error' => $e->getMessage(),
            ]);
        }
    }
};
