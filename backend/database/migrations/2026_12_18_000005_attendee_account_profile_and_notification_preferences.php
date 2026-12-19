<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Attendee account/dashboard/settings backend:
 *  - users.phone / avatar_url (profile), pending-email change flow
 *    (hashed single-use token + expiry; pending email is NOT applied
 *    until verified), anonymized_at marker for account deletion.
 *  - sessions.ip_address / user_agent / device_name so the sessions
 *    list can describe devices without exposing token material.
 *  - delivery_preferences email_* toggles (push toggles already
 *    exist: push_order_confirmation / push_event_reminder /
 *    push_promotional_offers, mapped to the canonical API names
 *    push_ticket_updates / push_event_reminders / push_marketing).
 *
 * Neon pooler lesson (25P02): NO transaction. Every step is guarded
 * (hasTable/hasColumn) so a rerun after a partial apply resumes.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    /** @var array<string, array<string, callable(Blueprint): void>> */
    private array $columns = [];

    public function up(): void
    {
        $this->addColumn('users', 'phone', fn (Blueprint $t) => $t->string('phone')->nullable());
        $this->addColumn('users', 'avatar_url', fn (Blueprint $t) => $t->string('avatar_url')->nullable());
        $this->addColumn('users', 'pending_email', fn (Blueprint $t) => $t->string('pending_email')->nullable());
        $this->addColumn('users', 'pending_email_token_hash', fn (Blueprint $t) => $t->string('pending_email_token_hash')->nullable());
        $this->addColumn('users', 'pending_email_expires_at', fn (Blueprint $t) => $t->timestamp('pending_email_expires_at')->nullable());
        $this->addColumn('users', 'anonymized_at', fn (Blueprint $t) => $t->timestamp('anonymized_at')->nullable());

        $this->addColumn('sessions', 'ip_address', fn (Blueprint $t) => $t->string('ip_address', 45)->nullable());
        $this->addColumn('sessions', 'user_agent', fn (Blueprint $t) => $t->string('user_agent', 512)->nullable());
        $this->addColumn('sessions', 'device_name', fn (Blueprint $t) => $t->string('device_name')->nullable());

        $this->addColumn('delivery_preferences', 'email_ticket_updates', fn (Blueprint $t) => $t->boolean('email_ticket_updates')->default(true));
        $this->addColumn('delivery_preferences', 'email_event_reminders', fn (Blueprint $t) => $t->boolean('email_event_reminders')->default(true));
        $this->addColumn('delivery_preferences', 'email_marketing', fn (Blueprint $t) => $t->boolean('email_marketing')->default(false));
    }

    public function down(): void
    {
        foreach ([
            'users' => ['phone', 'avatar_url', 'pending_email', 'pending_email_token_hash', 'pending_email_expires_at', 'anonymized_at'],
            'sessions' => ['ip_address', 'user_agent', 'device_name'],
            'delivery_preferences' => ['email_ticket_updates', 'email_event_reminders', 'email_marketing'],
        ] as $table => $columns) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            $existing = array_values(array_filter($columns, fn ($c) => Schema::hasColumn($table, $c)));
            if ($existing !== []) {
                Schema::table($table, fn (Blueprint $t) => $t->dropColumn($existing));
            }
        }
    }

    private function addColumn(string $table, string $column, callable $definition): void
    {
        if (Schema::hasTable($table) && ! Schema::hasColumn($table, $column)) {
            Schema::table($table, $definition);
        }
    }
};
