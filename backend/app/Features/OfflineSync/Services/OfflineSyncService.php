<?php

namespace App\Features\OfflineSync\Services;

use App\Features\Checkout\Models\Ticket;
use App\Features\OfflineSync\Models\OfflineTicketTombstone;
use App\Features\OfflineSync\Resources\OfflineEventResource;
use App\Features\OfflineSync\Resources\OfflineTicketResource;
use App\Features\OfflineSync\Resources\OfflineTierResource;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Schema;

/**
 * Unified offline sync protocol v2 — the single implementation behind
 * GET /offline-sync/tickets (canonical) and its deprecated alias
 * GET /me/tickets/for-offline-sync.
 *
 * Contract: {data:{protocolVersion, serverTime, lastSyncedAt,
 * syncVersion, events[], tiers[], tickets[] (flat), deletedTicketIds[],
 * hasMore, nextCursor, maxCacheAgeHours}}
 *
 * Auth: bearer user + X-Device-Token + X-Device-Secret; the device
 * must belong to the caller and have offline_enabled=true.
 * Scope: events the caller organizes or is venue staff for, within
 * the door window (starting within config door_window_hours, not
 * ended >24h ago — started-today events are included). Only
 * status=valid tickets sync, and only as a SHA-256 hash of the QR
 * payload, never the raw bearer payload; non-valid tickets are
 * delivered as deleted ids so stale cache rows are evicted.
 * Fraud-held tickets sync with fraudHeld=true so the offline
 * scanner refuses admission.
 */
class OfflineSyncService
{
    public const PROTOCOL_VERSION = 2;

    /**
     * @return array{status:int, body:array}
     */
    /**
     * Resolve + authorize the caller's offline device.
     *
     * @return array{device:?PushNotificationDevice, error:?array}
     */
    public function resolveDevice(Request $request): array
    {
        $deviceToken = $request->header('X-Device-Token');
        if (!$deviceToken) {
            return ['device' => null, 'error' => $this->error(400, 'X-Device-Token header is required.')];
        }

        $deviceSecret = $request->header('X-Device-Secret');
        if (!$deviceSecret) {
            return ['device' => null, 'error' => $this->error(400, 'X-Device-Secret header is required.')];
        }

        // Registration hashes the token as supplied; hex device
        // tokens are case-insensitive, so match either spelling or
        // an uppercase-registered device could never sync.
        $device = PushNotificationDevice::whereIn('token_hash', [
                hash('sha256', $deviceToken),
                hash('sha256', strtolower($deviceToken)),
                hash('sha256', strtoupper($deviceToken)),
            ])
            ->where('user_id', $request->user()->id)
            ->first();

        if (!$device || !$device->verifyDeviceSecret($deviceSecret)) {
            return ['device' => null, 'error' => $this->error(404, 'Device not found or invalid secret')];
        }

        return ['device' => $device, 'error' => null];
    }

    public function sync(Request $request): array
    {
        $user = $request->user();

        ['device' => $device, 'error' => $error] = $this->resolveDevice($request);
        if ($error !== null) {
            return $error;
        }

        if (!$device->offline_enabled) {
            return [
                'status' => 403,
                'body' => [
                    'message' => 'Offline sync is disabled for this device.',
                    'reason' => 'offline_disabled',
                ],
            ];
        }

        // PRD 295: malformed sync params are 422, never a silent
        // full resync (bad since) or a Postgres uuid-cast 500 (cursor).
        $sinceRaw = $request->query('last_sync_at') ?? $request->query('since');
        $since = $this->parseSince($sinceRaw);
        if ($sinceRaw !== null && $since === null) {
            return $this->error(422, 'Invalid last_sync_at timestamp.');
        }
        $perPageRaw = $request->query('per_page', 200);
        if (! is_numeric($perPageRaw) || (int) $perPageRaw < 1 || (int) $perPageRaw > 500) {
            return $this->error(422, 'per_page must be between 1 and 500.');
        }
        $perPage = (int) $perPageRaw;
        $cursor = $request->query('cursor');
        if ($cursor !== null && ! \Illuminate\Support\Str::isUuid((string) $cursor)) {
            return $this->error(422, 'Invalid cursor.');
        }

        $eventIds = $this->accessibleEventIds($user);

        $ticketsQuery = Ticket::whereIn('event_id', $eventIds)
            ->where('status', 'valid')
            ->with(['event', 'event.organizer', 'ticketTier', 'order', 'order.items', 'fraudEvents', 'order.fraudEvents']);

        if ($since !== null) {
            $sinceStr = $since->format('Y-m-d H:i:s');
            $ticketsQuery->where(function ($q) use ($sinceStr) {
                $q->where('tickets.updated_at', '>', $sinceStr)
                    ->orWhereHas('event', fn ($e) => $e->where('events.updated_at', '>', $sinceStr))
                    ->orWhereHas('ticketTier', fn ($t) => $t->where('ticket_tiers.updated_at', '>', $sinceStr));
            });
        }

        if ($cursor) {
            $ticketsQuery->where('tickets.id', '>', $cursor);
        }

        $tickets = $ticketsQuery->orderBy('tickets.id')->limit($perPage + 1)->get();
        $hasMore = $tickets->count() > $perPage;
        $tickets = $tickets->take($perPage);
        $nextCursor = $hasMore ? (string) $tickets->last()->id : null;

        // Normalized events/tiers: everything in window changed since
        // $since (all on full sync), plus any referenced by this page.
        $events = $this->eventsFor($eventIds, $since, $tickets->pluck('event_id')->all());
        $tiers = $this->tiersFor($eventIds, $since, $tickets->pluck('ticket_tier_id')->filter()->all());

        // Audit #49: deleted ids page with the same cursor/limit
        // discipline as tickets. Previously a full sync loaded and
        // returned every invalid/tombstoned id unbounded. Deleted
        // ids are uuid-ordered like tickets, so one cursor pages
        // both sets; when either set overflows the cursor advances
        // only to the earlier overflow point (the next page may
        // repeat some ids, which clients apply idempotently) and
        // nothing is skipped.
        [$deletedTicketIds, $deletedOverflowCursor] = $this->deletedTicketIdsPage(
            $user, $eventIds, $since, $cursor ? (string) $cursor : null, $perPage
        );
        if ($deletedOverflowCursor !== null) {
            $hasMore = true;
            $nextCursor = $nextCursor === null
                ? $deletedOverflowCursor
                : min($nextCursor, $deletedOverflowCursor);
        }

        $serverTime = now();
        $syncVersion = $this->syncVersion($tickets, $events, $tiers, $deletedTicketIds, $since);

        $device->markSynced();

        return [
            'status' => 200,
            'body' => [
                'data' => [
                    'protocolVersion' => self::PROTOCOL_VERSION,
                    'serverTime' => $serverTime->toIso8601String(),
                    'lastSyncedAt' => $serverTime->toIso8601String(),
                    'syncVersion' => $syncVersion,
                    'events' => OfflineEventResource::collection($events)->toArray($request),
                    'tiers' => OfflineTierResource::collection($tiers)->toArray($request),
                    'tickets' => OfflineTicketResource::collection($tickets)->toArray($request),
                    // PRD step 159 grouped view (additive; flat
                    // normalized tickets[] remains canonical).
                    'ticketsByEvent' => $tickets->groupBy('event_id')
                        ->map(fn ($group, $eventId) => [
                            'eventId' => is_numeric($eventId) ? (int) $eventId : $eventId,
                            'ticketIds' => $group->pluck('id')->map(fn ($id) => (string) $id)->values()->all(),
                        ])->values()->all(),
                    'deletedTicketIds' => $deletedTicketIds,
                    'deletedHasMore' => $deletedOverflowCursor !== null,
                    'hasMore' => $hasMore,
                    'nextCursor' => $nextCursor,
                    'maxCacheAgeHours' => (int) config('offline_sync.max_cache_age_hours', 24),
                ],
            ],
        ];
    }

    private function error(int $status, string $message): array
    {
        return ['status' => $status, 'body' => ['message' => $message]];
    }

    private function parseSince($value): ?Carbon
    {
        if (!$value || !is_string($value)) {
            return null;
        }

        try {
            // An unencoded +00:00 offset arrives as ' 00:00'.
            $value = preg_replace('/ (\d{2}:\d{2})$/', '+$1', trim($value)) ?? $value;

            return Carbon::parse($value)->utc();
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * Events the caller organizes or staffs, inside the door
     * window: starting within door_window_hours (default 24h,
     * matching max cache age) and not ended more than 24h ago.
     * Started-today events ARE included (doors-open is when offline
     * matters); far-future events never sync to staff devices.
     */
    private function accessibleEventIds(User $user): array
    {
        $cutoff = now()->subHours(24)->format('Y-m-d H:i:s');
        $doorOpensBy = now()->addHours(max(1, (int) config('offline_sync.door_window_hours', 24)))
            ->format('Y-m-d H:i:s');

        return Event::query()
            ->where(function ($q) use ($user) {
                $q->whereHas('organizer', fn ($o) => $o->where('user_id', $user->id))
                    ->orWhereHas('venueStaff', fn ($v) => $v->whereKey($user->id));
            })
            ->whereNotIn('status', ['cancelled', 'flagged', 'archived'])
            ->where('start_datetime', '<=', $doorOpensBy)
            ->where(function ($q) use ($cutoff) {
                $q->where('end_datetime', '>=', $cutoff)
                    ->orWhere(function ($q2) use ($cutoff) {
                        $q2->whereNull('end_datetime')
                            ->where('start_datetime', '>=', $cutoff);
                    });
            })
            ->orderBy('events.id')
            ->limit(200)
            ->pluck('id')
            ->all();
    }

    /**
     * Non-valid tickets in door-window events, as eviction ids:
     * valid-only sync must still tell devices to drop rows that
     * were checked in / voided / refunded since they cached them.
     *
     * @return string[]
     */
    private function invalidTicketIds(array $eventIds, ?Carbon $since, ?string $cursor = null, ?int $limit = null): array
    {
        if ($eventIds === []) {
            return [];
        }
        $query = Ticket::whereIn('event_id', $eventIds)
            ->where('status', '!=', 'valid');
        if ($since !== null) {
            $query->where('tickets.updated_at', '>', $since->format('Y-m-d H:i:s'));
        }
        if ($cursor !== null) {
            $query->where('tickets.id', '>', $cursor);
        }

        return $query->orderBy('tickets.id')
            ->when($limit !== null, fn ($q) => $q->limit($limit))
            ->pluck('id')->map(fn ($id) => (string) $id)->all();
    }

    /**
     * One bounded page of deleted (invalid + tombstoned) ticket
     * ids after $cursor, uuid-ordered. Returns [ids, overflowCursor]
     * where overflowCursor is the last id of this page when more
     * deleted ids remain beyond it, else null.
     *
     * @return array{0: string[], 1: ?string}
     */
    private function deletedTicketIdsPage(User $user, array $eventIds, ?Carbon $since, ?string $cursor, int $perPage): array
    {
        // Fetch one extra from each source to detect overflow
        // without loading the whole set.
        [$tombstoneIds, $scanCursor] = $this->tombstoneIds($user, $eventIds, $since, $cursor, $perPage + 1);
        $merged = array_values(array_unique(array_merge(
            $tombstoneIds,
            $this->invalidTicketIds($eventIds, $since, $cursor, $perPage + 1),
        )));
        sort($merged, SORT_STRING);
        if (count($merged) > $perPage) {
            $page = array_slice($merged, 0, $perPage);

            return [$page, (string) end($page)];
        }
        if ($scanCursor !== null) {
            // Tombstone scan hit its per-request bound with more rows
            // beyond it (audit #49 residual): signal overflow at the
            // last scanned id so the client pages on from there.
            // Invalid ids are already exhausted in this branch (else
            // merged would overflow), and any id past $scanCursor that
            // was returned now is simply repeated next page.
            return [$merged, $scanCursor];
        }

        return [$merged, null];
    }

    private function eventsFor(array $eventIds, ?Carbon $since, array $referencedIds)
    {
        $query = Event::whereIn('id', $eventIds)->with('organizer');

        if ($since !== null) {
            $sinceStr = $since->format('Y-m-d H:i:s');
            $query->where(function ($q) use ($sinceStr, $referencedIds) {
                $q->where('updated_at', '>', $sinceStr)
                    ->orWhereIn('id', $referencedIds);
            });
        }

        // Bounded (audit #49): door-window events referenced by /
        // changed for this page, capped -- never every event row.
        return $query->orderBy('id')->limit(200)->get();
    }

    private function tiersFor(array $eventIds, ?Carbon $since, array $referencedIds)
    {
        $query = TicketTier::whereIn('event_id', $eventIds);

        if ($since !== null) {
            $sinceStr = $since->format('Y-m-d H:i:s');
            $query->where(function ($q) use ($sinceStr, $referencedIds) {
                $q->where('updated_at', '>', $sinceStr)
                    ->orWhereIn('id', $referencedIds);
            });
        }

        return $query->orderBy('id')->limit(1000)->get();
    }

    /**
     * @return array{0: string[], 1: ?string} [ids, scanCursor] --
     * scanCursor is the last scanned ticket_id when the per-request
     * scan bound stopped the walk with more tombstones beyond it,
     * else null.
     */
    private function tombstoneIds(User $user, array $eventIds, ?Carbon $since, ?string $cursor = null, ?int $limit = null): array
    {
        if (!Schema::hasTable('offline_ticket_tombstones')) {
            return [[], null];
        }

        // Fetch in bounded batches until $limit unsuppressed ids
        // are collected or the set is exhausted: suppressed
        // transfer tombstones must not make a page look final
        // while more tombstones remain beyond it (audit #49).
        // Residual bound: the batch walk itself was unbounded -- a
        // long run of suppressed transfer tombstones made one sync
        // request scan (and live-ticket-check) every tombstone.
        // Cap rows scanned per request (~2 pages, 100..1000) and
        // report the scan cursor so paging resumes there.
        $scanCap = min(1000, max(100, 2 * ($limit ?? 500)));
        $scanned = 0;
        $ids = [];
        $batchCursor = $cursor;
        do {
            $query = OfflineTicketTombstone::query()
                ->where(function ($q) use ($user, $eventIds) {
                    $q->where('organizer_user_id', (string) $user->id)
                        ->orWhereIn('event_id', $eventIds);
                });
            if ($since !== null) {
                $query->where('deleted_at', '>', $since->format('Y-m-d H:i:s'));
            }
            if ($batchCursor !== null) {
                $query->where('ticket_id', '>', $batchCursor);
            }
            $batchSize = $limit === null ? 500 : max(1, min(500, $limit - count($ids) + 50));
            $batchSize = min($batchSize, $scanCap - $scanned);
            if ($batchSize < 1) {
                break;
            }
            $tombstones = $query->orderBy('ticket_id')->limit($batchSize)->get();
            if ($tombstones->isEmpty()) {
                break;
            }
            $scanned += $tombstones->count();
            $batchCursor = (string) $tombstones->last()->ticket_id;

            // Suppress transfer tombstones whose replacement row is
            // still syncable for the same organizer (delta delivers
            // the update; deleting it client-side would lose the
            // valid ticket).
            $liveTickets = Ticket::whereIn('id', $tombstones->pluck('ticket_id')->all())
                ->where('status', 'valid')
                ->with('event.organizer')
                ->get()
                ->keyBy(fn ($t) => (string) $t->id);

            foreach ($tombstones as $tombstone) {
                $live = $liveTickets->get((string) $tombstone->ticket_id);
                if ($live
                    && $tombstone->reason === 'transfer'
                    && $live->event?->organizer?->user_id !== null
                    && (string) $live->event->organizer->user_id === (string) $tombstone->organizer_user_id
                    && $live->updated_at !== null
                    && $live->updated_at->greaterThanOrEqualTo($tombstone->deleted_at)
                ) {
                    continue;
                }
                $ids[] = (string) $tombstone->ticket_id;
            }
            $ids = array_values(array_unique($ids));
        } while ($tombstones->count() === $batchSize
            && $scanned < $scanCap
            && ($limit === null || count($ids) < $limit));

        $ids = $limit === null ? $ids : array_slice($ids, 0, $limit);
        if ($scanned >= $scanCap && $batchCursor !== null
            && ($limit === null || count($ids) < $limit)) {
            // Stopped on the scan bound, not exhaustion: overflow
            // only if tombstones actually remain beyond the cursor.
            $more = OfflineTicketTombstone::query()
                ->where(function ($q) use ($user, $eventIds) {
                    $q->where('organizer_user_id', (string) $user->id)
                        ->orWhereIn('event_id', $eventIds);
                })
                ->when($since !== null, fn ($q) => $q->where('deleted_at', '>', $since->format('Y-m-d H:i:s')))
                ->where('ticket_id', '>', $batchCursor)
                ->exists();
            if ($more) {
                return [$ids, $batchCursor];
            }
        }

        return [$ids, null];
    }

    /**
     * Real server-derived version: newest change timestamp (unix
     * seconds) across the payload, never client-echoed.
     */
    private function syncVersion($tickets, $events, $tiers, array $deletedTicketIds, ?Carbon $since): int
    {
        $max = $since?->timestamp ?? 0;

        foreach ([$tickets, $events, $tiers] as $collection) {
            foreach ($collection as $model) {
                if ($model->updated_at !== null) {
                    $max = max($max, $model->updated_at->timestamp);
                }
            }
        }

        if ($deletedTicketIds !== [] && Schema::hasTable('offline_ticket_tombstones')) {
            $latest = OfflineTicketTombstone::whereIn('ticket_id', $deletedTicketIds)->max('deleted_at');
            if ($latest) {
                $max = max($max, Carbon::parse($latest)->timestamp);
            }
        }

        return $max;
    }
}
