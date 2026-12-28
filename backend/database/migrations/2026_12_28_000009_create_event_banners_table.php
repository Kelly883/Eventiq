<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Durable banner storage fallback (2026-12-28): Render's local
 * public disk is ephemeral — uploaded banners 404 after redeploy.
 * When S3/R2 is not fully configured, banner bytes live here and
 * are served from GET /api/events/{id}/banner.
 * Guarded/idempotent; single DDL statement, no transaction wrap.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('event_banners')) {
            return;
        }
        Schema::create('event_banners', function (Blueprint $table) {
            $table->unsignedBigInteger('event_id')->primary();
            $table->string('mime_type', 64);
            $table->binary('data');
            $table->string('sha256', 64);
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('event_banners');
    }
};
