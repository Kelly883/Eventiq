<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Finding #72: double opt-in state for newsletter subscribers. */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('newsletter_subscribers')) {
            return;
        }
        Schema::table('newsletter_subscribers', function (Blueprint $table) {
            if (! Schema::hasColumn('newsletter_subscribers', 'status')) {
                // Existing rows were recorded as subscribed; keep them
                // confirmed. New signups are written as 'pending'.
                $table->string('status', 20)->default('confirmed');
            }
            if (! Schema::hasColumn('newsletter_subscribers', 'confirmation_token_hash')) {
                $table->string('confirmation_token_hash', 64)->nullable()->index();
            }
            if (! Schema::hasColumn('newsletter_subscribers', 'confirmation_expires_at')) {
                $table->timestamp('confirmation_expires_at')->nullable();
            }
            if (! Schema::hasColumn('newsletter_subscribers', 'confirmation_sent_at')) {
                $table->timestamp('confirmation_sent_at')->nullable();
            }
            if (! Schema::hasColumn('newsletter_subscribers', 'confirmed_at')) {
                $table->timestamp('confirmed_at')->nullable();
            }
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable('newsletter_subscribers')) {
            return;
        }
        Schema::table('newsletter_subscribers', function (Blueprint $table) {
            foreach (['status', 'confirmation_token_hash', 'confirmation_expires_at', 'confirmation_sent_at', 'confirmed_at'] as $col) {
                if (Schema::hasColumn('newsletter_subscribers', $col)) {
                    $table->dropColumn($col);
                }
            }
        });
    }
};
