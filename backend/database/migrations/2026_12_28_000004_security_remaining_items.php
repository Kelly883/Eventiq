<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void {
        if (!Schema::hasTable('guest_refund_tokens')) {
            Schema::create('guest_refund_tokens', function (Blueprint $t) {
                $t->uuid('id')->primary();
                $t->uuid('ticket_id')->index();
                $t->string('email_hash', 64);
                $t->string('token_hash', 64)->unique();
                $t->timestamp('expires_at');
                $t->timestamp('used_at')->nullable();
                $t->timestamps();
            });
        }
        if (Schema::hasTable('users') && !Schema::hasColumn('users', 'two_factor_confirmed_at')) {
            Schema::table('users', fn (Blueprint $t) => $t->timestamp('two_factor_confirmed_at')->nullable());
        }
        if (!Schema::hasTable('csp_violation_reports')) {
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
        }
    }
    public function down(): void {
        Schema::dropIfExists('csp_violation_reports');
        Schema::dropIfExists('guest_refund_tokens');
        if (Schema::hasTable('users') && Schema::hasColumn('users', 'two_factor_confirmed_at')) {
            Schema::table('users', fn (Blueprint $t) => $t->dropColumn('two_factor_confirmed_at'));
        }
    }
};
