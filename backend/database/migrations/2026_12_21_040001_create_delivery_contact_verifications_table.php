<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * PRD 259: delivery email/phone verification codes. One row per
 * outstanding code (a resend replaces the previous row for that
 * user+channel). Only hashes are stored: target_hash binds the code
 * to the exact address/number it was sent to, code_hash is an HMAC
 * of channel|target|code, so a database leak yields neither the
 * contact nor a usable code.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('delivery_contact_verifications')) {
            return;
        }

        Schema::create('delivery_contact_verifications', function (Blueprint $table) {
            $table->id();
            $table->uuid('user_id');
            $table->string('channel', 16); // email|phone
            $table->string('target_hash', 64);
            $table->string('code_hash', 64);
            $table->unsignedTinyInteger('attempts')->default(0);
            $table->timestamp('expires_at');
            $table->timestamp('consumed_at')->nullable();
            $table->timestamps();
            $table->index(['user_id', 'channel']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('delivery_contact_verifications');
    }
};
