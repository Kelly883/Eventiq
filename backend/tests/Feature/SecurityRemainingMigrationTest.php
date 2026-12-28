<?php

namespace Tests\Feature;

use Illuminate\Database\Schema\Blueprint;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

class SecurityRemainingMigrationTest extends TestCase
{
    use RefreshDatabase;

    private function migration(): object
    {
        return require database_path('migrations/2026_12_28_000007_security_remaining_items.php');
    }

    public function test_autocommit_idempotent_and_resumes_partial_table(): void
    {
        $migration = $this->migration();
        $this->assertFalse($migration->withinTransaction);

        // Simulate the aborted 000004 attempt: partial table left behind.
        Schema::dropIfExists('guest_refund_tokens');
        Schema::create('guest_refund_tokens', function (Blueprint $t) {
            $t->uuid('id')->primary();
        });

        $migration->up();
        $migration->up(); // rerun resumes / no-ops, never 25P02

        $this->assertTrue(Schema::hasTable('guest_refund_tokens'));
        foreach (['ticket_id', 'email_hash', 'token_hash', 'expires_at', 'used_at'] as $column) {
            $this->assertTrue(Schema::hasColumn('guest_refund_tokens', $column), $column);
        }
        $this->assertTrue(Schema::hasTable('csp_violation_reports'));
        $this->assertTrue(Schema::hasColumn('users', 'two_factor_confirmed_at'));
    }
}
