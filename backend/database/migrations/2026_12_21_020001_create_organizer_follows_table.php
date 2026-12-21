<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Step 192: attendee -> organizer follows backing the Follow button on
 * the public organizer profile. users.id is a UUID and organizers.id is
 * bigint, so the FK column types must match exactly (the favorites
 * table originally got this wrong and blocked production migrations).
 */
return new class extends Migration
{
    // Same convention as the other migrations in this repo: managed
    // Postgres + pooler can abort an implicit transaction on catalog
    // introspection (SQLSTATE 25P02); guarded autocommit is re-runnable.
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('organizer_follows')) {
            return;
        }

        Schema::create('organizer_follows', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('user_id')->constrained('users')->cascadeOnDelete();
            $table->foreignId('organizer_id')->constrained('organizers')->cascadeOnDelete();
            $table->timestamps();

            $table->unique(['user_id', 'organizer_id']);
            $table->index('organizer_id');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('organizer_follows');
    }
};
