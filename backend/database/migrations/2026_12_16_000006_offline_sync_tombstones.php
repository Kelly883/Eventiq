<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Unified offline sync (protocol v2): ticket tombstones.
 *
 * Tickets are hard-deleted and void/refund is a status flip, so offline
 * caches previously had no way to learn a cached ticket was gone.
 * Tombstones are written by TicketObserver/EventObserver and served by
 * the sync endpoint as deletedTicketIds for delta syncs.
 *
 * device_secret already exists (2026_09_29_010634); no device columns
 * are needed. Idempotent / driver-safe (sqlite, MySQL, Postgres).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (!Schema::hasTable('offline_ticket_tombstones')) {
            Schema::create('offline_ticket_tombstones', function (Blueprint $table) {
                $table->id();
                // Ticket PKs are UUID strings; no FK (the ticket may be gone).
                $table->string('ticket_id', 64);
                $table->unsignedBigInteger('event_id')->nullable();
                // Organizer's user id at tombstone time, for sync scoping
                // even after the event/ticket rows disappear.
                $table->string('organizer_user_id', 64)->nullable();
                $table->string('reason', 32); // delete|void|refund|transfer|event_deleted
                $table->timestamp('deleted_at');
                $table->timestamp('created_at')->nullable();

                $table->index(['organizer_user_id', 'deleted_at'], 'offline_tombstones_org_deleted_idx');
                $table->index(['event_id', 'deleted_at'], 'offline_tombstones_event_deleted_idx');
                $table->index('ticket_id', 'offline_tombstones_ticket_idx');
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('offline_ticket_tombstones');
    }
};
