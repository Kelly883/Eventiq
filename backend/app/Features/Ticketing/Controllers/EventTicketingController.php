<?php

namespace App\Features\Ticketing\Controllers;

use App\Features\Ticketing\Requests\UpdateTicketTiersRequest;
use App\Features\Ticketing\Resources\TicketTierResource;
use App\Features\Ticketing\Services\TicketTierService;
use App\Http\Controllers\Controller;
use App\Models\Event;
use App\Services\Audit\AuditLogger;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Log;

class EventTicketingController extends Controller
{
    public function __construct(private TicketTierService $tierService) {}

    /**
     * PUT/PATCH /api/organizer/events/{event}/ticketing
     * Also handles PATCH /api/organizer/events/{eventId} with ticketTiers for spec compat
     */
    public function update(UpdateTicketTiersRequest $request, $eventId = null)
    {
        // Resolve event id from route param (supports {event} and {eventId})
        $eventId = $eventId ?? $request->route('event') ?? $request->route('eventId');
        // Also handle case where route param is named differently
        if (!$eventId) {
            $eventId = $request->route('event');
        }

        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        // Find event
        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::without('analyticsEventsMetric')->find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        // Check authorization — must be event organizer
        try {
            Gate::forUser($user)->authorize('view', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you are not the event organizer'], 403);
        }
        // Also check update permission explicitly
        try {
            Gate::forUser($user)->authorize('update', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you are not the event organizer'], 403);
        }

        $validated = $request->validated();
        $tiers = $validated['ticketTiers'] ?? $validated['tiers'] ?? [];

        $idempotencyKey = $request->header('Idempotency-Key');
        $idempotencyCacheKey = null;
        $idempotencyLock = null;
        $payloadHash = hash('sha256', json_encode($tiers));
        if ($idempotencyKey) {
            $idempotencyCacheKey = 'event:ticketing:update:' . $user->id . ':' . $event->id . ':' . sha1($idempotencyKey);
            if ($cached = Cache::get($idempotencyCacheKey)) {
                return $this->idempotentReplay($cached, $payloadHash);
            }
            // Serialize concurrent duplicates (same key): the loser
            // waits, then replays instead of syncing a second time.
            $idempotencyLock = Cache::lock($idempotencyCacheKey . ':lock', 30);
            if (! $idempotencyLock->block(10)) {
                return response()->json(['message' => 'Duplicate request in progress. Please retry.'], 409);
            }
            if ($cached = Cache::get($idempotencyCacheKey)) {
                $idempotencyLock->release();

                return $this->idempotentReplay($cached, $payloadHash);
            }
        }

        try {
            $updatedTiers = DB::transaction(function () use ($event, $tiers, $user, $request, $validated) {
                // Use service to sync (passes user/request for per-tier audit logging)
                return $this->tierService->syncTiers($event->id, $tiers, $user, $request, (bool) ($validated['confirm_delete_sold_tiers'] ?? false));
            });

            $event->load(['ticketTiers', 'organizer']);
            // Also load via service result to ensure fresh
            $event->setRelation('ticketTiers', $updatedTiers);

            $createdTiers = collect($updatedTiers)->filter(fn ($t) => $t->wasRecentlyCreated)->count();
            $deletedTiers = 0; // exact count is in per-tier audit entries

            AuditLogger::forEvent(
                action: 'ticket_tier.updated',
                user: $user,
                eventId: (string) $event->id,
                newValues: [
                    'tiers_synced' => count($updatedTiers),
                    'created' => $createdTiers,
                    'deleted' => $deletedTiers,
                ],
                request: $request,
                description: "Ticket tiers synced for event '{$event->title}'"
            );

            $response = response()->json([
                'message' => 'Event and ticket tiers updated successfully',
                'data' => [
                    'event' => [
                        'id' => $event->id,
                        'title' => $event->title,
                    ],
                    'ticketTiers' => TicketTierResource::collection($updatedTiers),
                ],
            ], 200);

            if ($idempotencyCacheKey) {
                try {
                    Cache::put($idempotencyCacheKey, [
                        '_payload_hash' => $payloadHash,
                        'response' => $response->getData(true),
                    ], 86400);
                } catch (\Throwable $e) {}
            }
            $idempotencyLock?->release();

            return $response;
        } catch (\Illuminate\Validation\ValidationException $e) {
            $idempotencyLock?->release();
            throw $e;
        } catch (\Throwable $e) {
            $idempotencyLock?->release();
            Log::error('Ticket tier sync failed', ['event_id' => $eventId, 'error' => $e->getMessage(), 'trace' => $e->getTraceAsString()]);

            return response()->json(['message' => 'Failed to update ticket tiers'], 500);
        }
    }

    private function idempotentReplay(array $cached, string $payloadHash)
    {
        // Legacy entries stored the bare response; new entries bind
        // the key to one payload — reuse with a different payload
        // is a conflict, never a stale success.
        if (isset($cached['_payload_hash'])) {
            if (! hash_equals($cached['_payload_hash'], $payloadHash)) {
                return response()->json(['message' => 'Idempotency-Key already used with a different payload.'], 409);
            }

            return response()->json($cached['response'], 200);
        }

        return response()->json($cached, 200);
    }
}
