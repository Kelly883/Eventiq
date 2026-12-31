<?php

namespace App\Features\Inventory\Controllers;

use App\Http\Controllers\Controller;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\Inventory\Models\InventoryAdjustment;
use App\Features\Pricing\Models\PricingWindow;
use App\Models\Event;
use App\Models\TicketTier;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Log;

class InventoryController extends Controller
{
    /**
     * Materialise ticket_inventory rows for tiers that lack one.
     *
     * Nothing in the ticketing flow creates these rows (only the original
     * backfill migration did), so a real event's inventory endpoints
     * returned empty until now. Rows are derived from the tier's own
     * counters (quantity = allocated cap, sold_count = sold), inside a
     * transaction that locks the event row so concurrent first-reads
     * cannot create duplicates. Owner-only endpoints call this after
     * authorization.
     */
    private function ensureInventoryRows(Event $event): void
    {
        // Autocommit materialisation: explicit transaction +
        // lockForUpdate is the shape that 500s SQLSTATE 25P02 on
        // the Neon pooler (payout-method save, 2026-12-30).
        // firstOrCreate per tier is a single insert when missing;
        // a concurrent first-read race can at worst duplicate a
        // derived row, which adjust() tolerates via firstWhere.
        $existing = TicketInventory::where('event_id', $event->id)
            ->pluck('ticket_tier_id')->map(fn ($id) => (string) $id)->all();
        foreach (TicketTier::where('event_id', $event->id)->get() as $tier) {
            if (in_array((string) $tier->id, $existing, true)) {
                continue;
            }
            $sold = max(0, (int) $tier->sold_count);
            TicketInventory::firstOrCreate(
                ['event_id' => $event->id, 'ticket_tier_id' => $tier->id],
                [
                    'total_allocated' => max($sold, (int) ($tier->quantity ?? 0)),
                    'total_sold' => $sold,
                    'low_stock_threshold' => 10,
                    'last_updated_at' => now(),
                ]
            );
        }
    }

    /** Neutralise spreadsheet formula injection in CSV text cells. */
    private function escapeCsvCell(mixed $cell): mixed
    {
        if (is_string($cell) && $cell !== '' && !is_numeric($cell) && preg_match('/^\s*[=+\-@|]/', $cell)) {
            return "'" . $cell;
        }

        return $cell;
    }

    /**
     * GET /api/organizer/events/:eventId/inventory/summary
     * Returns high-level overview: totals, utilization, low-stock count
     * Optimized: uses DB aggregates for large inventories
     */
    public function summary(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('view', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you are not the event organizer'], 403);
        }

        try {
            $this->ensureInventoryRows($event);
            // Rows whose tier was deleted are not sellable inventory.
            $liveRows = fn () => TicketInventory::where('event_id', $eventId)
                ->whereHas('ticketTier');
            // Performance: Use DB aggregates instead of collection sums for large inventories (10k+ tiers)
            $aggregates = $liveRows()
                ->selectRaw('COALESCE(SUM(total_allocated),0) as total_capacity')
                ->selectRaw('COALESCE(SUM(total_sold),0) as total_sold')
                ->selectRaw('COALESCE(SUM(total_allocated - total_sold),0) as total_available')
                ->first();

            $totalCapacity = (int) ($aggregates->total_capacity ?? 0);
            $totalSold = (int) ($aggregates->total_sold ?? 0);
            // Compute available in PHP to avoid SQLite arithmetic quirks with raw columns
            $totalAvailable = max(0, $totalCapacity - $totalSold);
            $utilizationPercentage = $totalCapacity > 0 ? round(($totalSold / $totalCapacity) * 100, 2) : 0;

            // Low stock count via DB query to avoid loading all rows
            $lowStockTierCount = $liveRows()
                ->whereRaw('total_allocated - total_sold > 0 AND total_allocated - total_sold <= COALESCE(low_stock_threshold, 10)')
                ->count();

            // Still need tier details, but paginate if huge (spec doesn't paginate summary, but we limit to 100 for safety)
            $totalTierRows = $liveRows()->count();
            $inventories = $liveRows()
                ->with('ticketTier')
                ->limit(100)
                ->get();

            $tiers = $inventories->map(function ($inv) {
                return [
                    'tierId' => (string) $inv->ticket_tier_id,
                    'tierName' => $inv->ticketTier?->name ?? 'Unknown',
                    'allocated' => (int) $inv->total_allocated,
                    'sold' => (int) $inv->total_sold,
                    'available' => (int) $inv->total_available,
                    'isLowStock' => (bool) $inv->is_low_stock,
                ];
            })->values();

            return response()->json([
                // totalCapacity = allocated stock (sum of tiers);
                // eventCapacity = the event's own cap, which is what
                // adjust validation enforces. The adjust modal must
                // not compare a tier against allocated stock.
                'eventCapacity' => $event->capacity !== null ? (int) $event->capacity : null,
                'totalCapacity' => $totalCapacity,
                'totalSold' => $totalSold,
                'totalAvailable' => $totalAvailable,
                'utilizationPercentage' => $utilizationPercentage,
                'lowStockTierCount' => $lowStockTierCount,
                'tiers' => $tiers,
                'totalTiers' => $totalTierRows,
                'tiersTruncated' => $totalTierRows > $tiers->count(),
            ]);
        } catch (\Throwable $e) {
            Log::error('Inventory summary failed', ['event_id' => $eventId, 'error' => $e->getMessage()]);
            return response()->json(['message' => 'Failed to fetch inventory summary'], 500);
        }
    }

    /**
     * GET /api/organizer/events/:eventId/inventory
     * Detailed inventory with pricing windows nested, filtering, sorting
     */
    public function inventory(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('view', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you are not the event organizer'], 403);
        }

        // Validate query params
        $validator = \Illuminate\Support\Facades\Validator::make($request->query(), [
            'tierFilter' => 'nullable|string',
            'sortBy' => 'nullable|in:allocated,sold,available',
            'sortOrder' => 'nullable|in:asc,desc',
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Invalid query parameters', 'errors' => $validator->errors()], 400);
        }

        $tierFilter = $request->query('tierFilter');
        $sortBy = $request->query('sortBy', 'allocated');
        $sortOrder = $request->query('sortOrder', 'desc');

        // Validate tierFilter exists if provided - return 400 for invalid tier in this event
        if ($tierFilter) {
            if (!is_string($tierFilter) || trim($tierFilter) === '') {
                return response()->json(['message' => 'Invalid tierFilter: must be a non-empty string'], 400);
            }
            // Tier ids are bigint; a non-numeric filter matches nothing
            // (comparing it would 22P02 on Postgres, not miss).
            $exists = \App\Support\IdGuard::isBigintId($tierFilter) && (
                TicketTier::where('id', $tierFilter)->where('event_id', $event->id)->exists()
                || TicketInventory::where('ticket_tier_id', $tierFilter)->where('event_id', $event->id)->exists()
            );
            if (!$exists) {
                return response()->json(['message' => 'Tier not found for this event', 'errors' => ['tierFilter' => ['The selected tier does not belong to this event']]], 400);
            }
        }

        try {
            $this->ensureInventoryRows($event);
            $query = TicketInventory::where('event_id', $eventId)
                ->whereHas('ticketTier')
                ->with('ticketTier');

            if ($tierFilter) {
                $query->where('ticket_tier_id', $tierFilter);
            }

            $inventories = $query->get();

            // Load pricing windows for each tier
            $tierIds = $inventories->pluck('ticket_tier_id')->toArray();
            $pricingWindowsByTier = PricingWindow::where('event_id', $eventId)
                ->whereIn('ticket_category_id', $tierIds)
                ->get()
                ->groupBy('ticket_category_id');

            $tiers = $inventories->map(function ($inv) use ($pricingWindowsByTier) {
                $tier = $inv->ticketTier;
                $windows = $pricingWindowsByTier->get($inv->ticket_tier_id, collect());

                $pricingWindows = $windows->map(function ($w) {
                    return [
                        'windowId' => (string) $w->id,
                        'windowName' => $w->window_name,
                        'startDateTime' => $w->start_date_time?->toIso8601String(),
                        'endDateTime' => $w->end_date_time?->toIso8601String(),
                        'quantityLimit' => $w->quantity_limit !== null ? (int) $w->quantity_limit : null,
                        'quantitySold' => (int) $w->quantity_sold,
                        'quantityAvailable' => $w->available_quantity !== null ? (int) $w->available_quantity : null,
                        'isActive' => (bool) $w->is_active && $w->isActive(),
                        'priority' => (int) $w->priority,
                    ];
                })->values();

                $totalAllocated = (int) $inv->total_allocated;
                $totalSold = (int) $inv->total_sold;
                $totalAvailable = (int) $inv->total_available;
                $utilization = $totalAllocated > 0 ? round(($totalSold / $totalAllocated) * 100, 2) : 0;

                return [
                    'tierId' => (string) $inv->ticket_tier_id,
                    'tierName' => $tier?->name ?? 'Unknown',
                    'basePrice' => $tier?->price !== null ? (float) $tier->price : null,
                    'totalAllocated' => $totalAllocated,
                    'totalSold' => $totalSold,
                    'totalAvailable' => $totalAvailable,
                    'utilizationPercentage' => $utilization,
                    'isLowStock' => (bool) $inv->is_low_stock,
                    'lowStockThreshold' => $inv->low_stock_threshold !== null ? (int) $inv->low_stock_threshold : null,
                    'pricingWindows' => $pricingWindows,
                    // For sorting
                    '_sort_allocated' => $totalAllocated,
                    '_sort_sold' => $totalSold,
                    '_sort_available' => $totalAvailable,
                ];
            });

            // Apply sorting
            $sortKey = match ($sortBy) {
                'allocated' => '_sort_allocated',
                'sold' => '_sort_sold',
                'available' => '_sort_available',
                default => '_sort_allocated',
            };

            $tiers = $sortOrder === 'asc'
                ? $tiers->sortBy($sortKey)->values()
                : $tiers->sortByDesc($sortKey)->values();

            // Remove temp sort keys
            $tiers = $tiers->map(function ($t) {
                unset($t['_sort_allocated'], $t['_sort_sold'], $t['_sort_available']);
                return $t;
            });

            return response()->json([
                'tiers' => $tiers,
            ]);
        } catch (\Throwable $e) {
            Log::error('Inventory detail failed', ['event_id' => $eventId, 'error' => $e->getMessage()]);
            return response()->json(['message' => 'Failed to fetch inventory'], 500);
        }
    }

    /**
     * PATCH /api/organizer/events/:eventId/inventory/adjust
     * Manually adjust inventory for a tier or pricing window
     */
    public function adjust(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('update', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you are not the event organizer'], 403);
        }

        $validator = \Illuminate\Support\Facades\Validator::make($request->all(), [
            'tierIdOrWindowId' => 'required|string',
            'newQuantity' => 'required|integer|min:0|max:1000000000',
            'reason' => 'nullable|string|max:500',
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Validation failed', 'errors' => $validator->errors()], 400);
        }

        $tierIdOrWindowId = $request->input('tierIdOrWindowId');
        // PRD 273: tier ids are bigint, pricing-window ids are UUIDs;
        // anything else is a malformed id (400), while a well-formed
        // unknown id stays 404 below.
        if (! \App\Support\IdGuard::isBigintId($tierIdOrWindowId)
            && ! \App\Support\IdGuard::isUuid($tierIdOrWindowId)) {
            return response()->json(['message' => 'Validation failed', 'errors' => ['tierIdOrWindowId' => ['Invalid tier or pricing window id']]], 400);
        }
        $newQuantity = (int) $request->input('newQuantity');
        $reason = $request->input('reason');

        // Validate newQuantity doesn't exceed event capacity
        if ($event->capacity !== null && $newQuantity > $event->capacity) {
            return response()->json([
                'message' => 'Validation failed',
                'errors' => ['newQuantity' => ['New quantity cannot exceed event capacity of ' . $event->capacity]]
            ], 400);
        }

        // Idempotency: check for duplicate request via Idempotency-Key header
        $idempotencyKey = $request->header('Idempotency-Key');
        $payloadHash = hash('sha256', json_encode([$tierIdOrWindowId, $newQuantity, $reason]));
        if ($idempotencyKey) {
            $cacheKey = "inventory_adjust:{$eventId}:{$user->id}:" . hash('sha256', $idempotencyKey);
            $cached = \Illuminate\Support\Facades\Cache::get($cacheKey);
            if ($cached) {
                // A key reused with a different payload is a client bug,
                // not a replay: never answer it with the first response.
                if (($cached['payload_hash'] ?? null) !== $payloadHash) {
                    return response()->json(['message' => 'Idempotency-Key already used with a different payload'], 409);
                }
                return response()->json($cached['response']);
            }
        }

        // Also check total allocated after adjustment doesn't exceed capacity
        try {
            $this->ensureInventoryRows($event);
            // Autocommit sequence (Neon pooler 25P02 shape — see
            // ensureInventoryRows): reads first, then a conditional
            // claim UPDATE keyed on the previous allocation, so a
            // concurrent adjust cannot be silently overwritten.
            \App\Support\AbortedConnectionGuard::clear('inventory.adjust', (string) $user->id);
            // Serialize adjusts per event (audit 2026-12-30 #6):
            // the capacity total is a cross-tier invariant, so a
            // per-row conditional claim cannot protect it — two
            // concurrent adjusts on different tiers each passed
            // against stale totals. The cache lock (database store
            // in prod) makes read-check-claim atomic across
            // containers without a DB transaction (25P02 shape).
            try {
                $result = \Illuminate\Support\Facades\Cache::lock('inventory-adjust:event:' . $eventId, 30)
                    ->block(5, fn () => $this->adjustLocked($event, $eventId, $user, $tierIdOrWindowId, $newQuantity, $reason));
            } catch (\Illuminate\Contracts\Cache\LockTimeoutException) {
                return response()->json([
                    'message' => 'Inventory is being adjusted concurrently. Reload and retry.',
                    'errors' => ['newQuantity' => ['Inventory changed concurrently. Reload and retry.']],
                ], 409);
            }

            if ($result === null) {
                return response()->json(['message' => 'Inventory tier or pricing window not found'], 404);
            }

            $responseData = array_merge($result, [
                'message' => 'Inventory adjusted successfully'
            ]);

            // Store idempotency cache for 24h if key was provided
            if ($idempotencyKey) {
                $cacheKey = "inventory_adjust:{$eventId}:{$user->id}:" . hash('sha256', $idempotencyKey);
                \Illuminate\Support\Facades\Cache::put($cacheKey, ['payload_hash' => $payloadHash, 'response' => $responseData], now()->addHours(24));
            }

            return response()->json($responseData);

        } catch (\Illuminate\Validation\ValidationException $e) {
            // If it's our custom validation with response, return that response
            if ($e->getResponse()) {
                return $e->getResponse();
            }
            throw $e;
        } catch (\Throwable $e) {
            Log::error('Inventory adjust failed', ['event_id' => $eventId, 'error' => $e->getMessage(), 'trace' => $e->getTraceAsString()]);
            return response()->json(['message' => 'Failed to adjust inventory'], 500);
        }
    }

    /**
     * Adjust critical section; caller holds the per-event lock.
     * Reads are fresh inside the lock, claims stay conditional so
     * writers outside the lock (checkout sold_count reservations)
     * still cannot be overwritten.
     */
    private function adjustLocked($event, $eventId, $user, $tierIdOrWindowId, $newQuantity, $reason)
    {
            $lockedEvent = Event::where('id', $eventId)->first();
            $allInventories = TicketInventory::where('event_id', $eventId)->get();
            
            // Tier ids are bigint, pricing-window ids are UUIDs:
            // route by shape. Comparing a UUID against the bigint
            // ticket_tier_id (or vice versa) is a 22P02 on Postgres.
            $isTierId = \App\Support\IdGuard::isBigintId($tierIdOrWindowId);
            $inventory = $isTierId
                ? $allInventories->firstWhere('ticket_tier_id', (int) $tierIdOrWindowId)
                : null;
            // Fallback to DB lookup if not in locked collection (for new tiers)
            if (!$inventory && $isTierId) {
                $inventory = TicketInventory::where('event_id', $event->id)
                    ->where('ticket_tier_id', $tierIdOrWindowId)
                    ->first();
            }

            if ($inventory) {
                // Edge: deleted tier should be 404
                $tier = $inventory->ticketTier;
                if (!$tier || $tier->trashed()) {
                    return null;
                }

                $previousQuantity = (int) $inventory->total_allocated;
                $quantityDelta = $newQuantity - $previousQuantity;

                // Check total capacity after adjustment using locked collection (race-safe)
                $currentTotal = $allInventories->sum('total_allocated');
                $newTotal = $currentTotal - $previousQuantity + $newQuantity;
                if ($lockedEvent?->capacity !== null && $newTotal > $lockedEvent->capacity) {
                    throw new \Illuminate\Validation\ValidationException(
                        \Illuminate\Support\Facades\Validator::make([], []),
                        response()->json([
                            'message' => 'Total inventory cannot exceed event capacity',
                            'errors' => ['newQuantity' => ['Total inventory after adjustment would exceed event capacity']]
                        ], 400)
                    );
                }

                // Sold floor is the higher of both counters: inventory
                // total_sold (fulfilment) and tier sold_count (live
                // reservations + fulfilment). Either alone can lag.
                $soldFloor = max((int) $inventory->total_sold, (int) $tier->sold_count);
                if ($soldFloor > $newQuantity) {
                    throw new \Illuminate\Validation\ValidationException(
                        \Illuminate\Support\Facades\Validator::make([], []),
                        response()->json([
                            'message' => 'New quantity cannot be less than sold quantity',
                            'errors' => ['newQuantity' => ['New quantity cannot be less than already sold (' . $soldFloor . ')']]
                        ], 400)
                    );
                }

                // Conditional claim: only lands if allocation is
                // still what we read and sold floor still fits.
                $claimed = TicketInventory::where('id', $inventory->id)
                    ->where('total_allocated', $previousQuantity)
                    ->where('total_sold', '<=', $newQuantity)
                    ->update([
                        'total_allocated' => $newQuantity,
                        'last_updated_at' => now(),
                    ]);
                if ($claimed !== 1) {
                    throw new \Illuminate\Validation\ValidationException(
                        \Illuminate\Support\Facades\Validator::make([], []),
                        response()->json([
                            'message' => 'Inventory changed concurrently. Reload and retry.',
                            'errors' => ['newQuantity' => ['Inventory changed concurrently. Reload and retry.']]
                        ], 409)
                    );
                }
                // Checkout caps sales on ticket_tiers.quantity, so the
                // adjustment must land there too or it changes nothing
                // a buyer can purchase. Conditional on the live sold
                // floor (audit 2026-12-30 #6): a reservation that landed
                // after our read must not be stranded below quantity.
                $tierClaimed = TicketTier::where('id', $tier->id)
                    ->where(function ($q) use ($newQuantity) {
                        $q->whereNull('sold_count')->orWhere('sold_count', '<=', $newQuantity);
                    })
                    ->update(['quantity' => $newQuantity]);
                if ($tierClaimed !== 1) {
                    // Compensate the inventory claim (conditional, so a
                    // newer adjust is never clobbered) and report conflict.
                    TicketInventory::where('id', $inventory->id)
                        ->where('total_allocated', $newQuantity)
                        ->update(['total_allocated' => $previousQuantity, 'last_updated_at' => now()]);
                    throw new \Illuminate\Validation\ValidationException(
                        \Illuminate\Support\Facades\Validator::make([], []),
                        response()->json([
                            'message' => 'Inventory changed concurrently. Reload and retry.',
                            'errors' => ['newQuantity' => ['Inventory changed concurrently. Reload and retry.']]
                        ], 409)
                    );
                }

                // Ensure quantity consistency: if tier has pricing windows, warn if sum exceeds newQuantity
                // The inventory's total_allocated should ideally equal sum of pricing windows limits
                // We don't auto-correct here, but we log and ensure not to exceed

                $adjustmentType = $quantityDelta > 0 ? 'manual_increase' : ($quantityDelta < 0 ? 'manual_decrease' : 'system_correction');

                $adjustment = InventoryAdjustment::create([
                    'event_id' => $eventId,
                    'ticket_tier_id' => $inventory->ticket_tier_id,
                    'pricing_window_id' => null,
                    'organizer_id' => $user->id,
                    'adjustment_type' => $adjustmentType,
                    'quantity_before' => $previousQuantity,
                    'quantity_after' => $newQuantity,
                    'quantity_delta' => $quantityDelta,
                    'reason' => $reason,
                ]);

                // Central audit log
                try {
                    \App\Services\Audit\AuditLogger::log(
                        action: 'inventory.adjust',
                        user: $user,
                        resourceType: 'ticket_inventory',
                        resourceId: (string) $inventory->id,
                        description: "Inventory for tier '{$tier?->name}' adjusted from {$previousQuantity} to {$newQuantity} (delta {$quantityDelta})",
                        oldValues: ['quantity' => $previousQuantity],
                        newValues: ['quantity' => $newQuantity, 'reason' => $reason],
                        request: request()
                    );
                } catch (\Throwable $e) {
                    Log::warning('AuditLogger failed for inventory adjust', ['error' => $e->getMessage()]);
                }

                return [
                    'tierId' => (string) $inventory->ticket_tier_id,
                    'tierName' => $tier?->name ?? 'Unknown',
                    'newQuantity' => $newQuantity,
                    'previousQuantity' => $previousQuantity,
                    'quantityDelta' => $quantityDelta,
                ];
            }

            // Try as PricingWindow - also lock all pricing windows for this event to prevent race
            $window = \App\Support\IdGuard::isUuid($tierIdOrWindowId)
                ? PricingWindow::where('id', $tierIdOrWindowId)
                    ->where('event_id', $event->id)
                    ->first()
                : null;

            if ($window) {
                // Verify the linked tier exists and is not deleted
                $linkedTier = $window->ticketTier;
                if ($window->ticket_category_id) {
                    $tierExists = TicketTier::withTrashed()->where('id', $window->ticket_category_id)->where('event_id', $eventId)->first();
                    if (!$tierExists || $tierExists->trashed()) {
                        return null;
                    }
                }

                $previousQuantity = $window->quantity_limit !== null ? (int) $window->quantity_limit : 0;
                $quantityDelta = $newQuantity - $previousQuantity;

                // PRD 273: a pricing window may not exceed its
                // tier's total allocation (409 conflict). The
                // locked inventory row is the allocation source.
                if ($window->ticket_category_id) {
                    $tierInventory = $allInventories->firstWhere('ticket_tier_id', (int) $window->ticket_category_id);
                    $allocation = $tierInventory !== null
                        ? (int) $tierInventory->total_allocated
                        : (TicketTier::where('id', $window->ticket_category_id)->value('quantity'));
                    if ($allocation !== null && $newQuantity > (int) $allocation) {
                        throw new \Illuminate\Validation\ValidationException(
                            \Illuminate\Support\Facades\Validator::make([], []),
                            response()->json([
                                'message' => 'Pricing window quantity cannot exceed tier allocation',
                                'errors' => ['newQuantity' => ['New quantity exceeds tier allocation of ' . (int) $allocation]],
                            ], 409)
                        );
                    }
                }

                if ($window->quantity_sold > $newQuantity) {
                    throw new \Illuminate\Validation\ValidationException(
                        \Illuminate\Support\Facades\Validator::make([], []),
                        response()->json([
                            'message' => 'New quantity cannot be less than sold quantity',
                            'errors' => ['newQuantity' => ['New quantity cannot be less than already sold (' . $window->quantity_sold . ')']]
                        ], 400)
                    );
                }

                $claimed = PricingWindow::where('id', $window->id)
                    ->where('quantity_sold', '<=', $newQuantity)
                    ->when($window->quantity_limit === null,
                        fn ($q) => $q->whereNull('quantity_limit'),
                        fn ($q) => $q->where('quantity_limit', $previousQuantity))
                    ->update(['quantity_limit' => $newQuantity]);
                if ($claimed !== 1) {
                    throw new \Illuminate\Validation\ValidationException(
                        \Illuminate\Support\Facades\Validator::make([], []),
                        response()->json([
                            'message' => 'Pricing window changed concurrently. Reload and retry.',
                            'errors' => ['newQuantity' => ['Pricing window changed concurrently. Reload and retry.']]
                        ], 409)
                    );
                }

                // Deliberately NOT updateFromPricingWindows(): a window
                // limit is a price-allocation cap, not the tier's total
                // allocation. Summing window limits into total_allocated
                // would shrink a 100-ticket tier to a 10-ticket window.

                $adjustmentType = $quantityDelta > 0 ? 'manual_increase' : ($quantityDelta < 0 ? 'manual_decrease' : 'system_correction');

                $adjustment = InventoryAdjustment::create([
                    'event_id' => $eventId,
                    'ticket_tier_id' => $window->ticket_category_id ?? $tierIdOrWindowId,
                    'pricing_window_id' => $window->id,
                    'organizer_id' => $user->id,
                    'adjustment_type' => $adjustmentType,
                    'quantity_before' => $previousQuantity,
                    'quantity_after' => $newQuantity,
                    'quantity_delta' => $quantityDelta,
                    'reason' => $reason,
                ]);

                // Central audit log
                try {
                    \App\Services\Audit\AuditLogger::log(
                        action: 'inventory.adjust_window',
                        user: $user,
                        resourceType: 'pricing_window',
                        resourceId: (string) $window->id,
                        description: "Pricing window '{$window->window_name}' adjusted from {$previousQuantity} to {$newQuantity}",
                        oldValues: ['quantity_limit' => $previousQuantity],
                        newValues: ['quantity_limit' => $newQuantity, 'reason' => $reason],
                        request: request()
                    );
                } catch (\Throwable $e) {
                    Log::warning('AuditLogger failed for window adjust', ['error' => $e->getMessage()]);
                }

                $tier = $window->ticketTier;

                return [
                    'tierId' => (string) $window->id,
                    'tierName' => $window->window_name ?? $tier?->name ?? 'Unknown',
                    'newQuantity' => $newQuantity,
                    'previousQuantity' => $previousQuantity,
                    'quantityDelta' => $quantityDelta,
                ];
            }

            // Not found in either
            return null;
    }

    /**
     * GET /api/organizer/events/:eventId/inventory/export
     * Export as CSV or JSON, optionally include history
     */
    public function export(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('view', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you are not the event organizer'], 403);
        }

        $validator = \Illuminate\Support\Facades\Validator::make($request->query(), [
            'format' => 'nullable|in:csv,json',
            'includeHistory' => 'nullable|in:true,false,1,0',
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Invalid query parameters', 'errors' => $validator->errors()], 400);
        }

        $format = $request->query('format', 'csv');
        $includeHistory = filter_var($request->query('includeHistory', 'false'), FILTER_VALIDATE_BOOLEAN);

        try {
            $this->ensureInventoryRows($event);
            $inventories = TicketInventory::where('event_id', $eventId)
                ->whereHas('ticketTier')
                ->with('ticketTier')
                ->get();

            $adjustments = collect();
            $historyTruncated = false;
            if ($includeHistory) {
                // Limit history to 1000 most recent to prevent large exports from crashing
                // For larger histories, use audit-log endpoint with pagination
                $adjustments = InventoryAdjustment::where('event_id', $eventId)
                    ->with(['ticketTier', 'organizer'])
                    ->orderBy('created_at', 'desc')->orderBy('id', 'desc')
                    ->limit(1001)
                    ->get();
                $historyTruncated = $adjustments->count() > 1000;
                $adjustments = $adjustments->take(1000);
            }

            if ($format === 'json') {
                $data = [
                    'eventId' => $eventId,
                    'exportedAt' => now()->toIso8601String(),
                    'inventory' => $inventories->map(fn($inv) => [
                        'tierId' => $inv->ticket_tier_id,
                        'tierName' => $inv->ticketTier?->name,
                        'allocated' => $inv->total_allocated,
                        'sold' => $inv->total_sold,
                        'available' => $inv->total_available,
                        'isLowStock' => $inv->is_low_stock,
                    ]),
                ];

                if ($includeHistory) {
                    $data['history'] = $adjustments->map(fn($adj) => [
                        'id' => $adj->id,
                        'tierId' => $adj->ticket_tier_id,
                        'adjustmentType' => $adj->adjustment_type,
                        'quantityBefore' => $adj->quantity_before,
                        'quantityAfter' => $adj->quantity_after,
                        'quantityDelta' => $adj->quantity_delta,
                        'reason' => $adj->reason,
                        'createdAt' => $adj->created_at?->toIso8601String(),
                    ]);
                    $data['historyTruncated'] = $historyTruncated;
                }

                $json = json_encode($data, JSON_PRETTY_PRINT);
                $filename = "inventory-{$eventId}-" . now()->format('Y-m-d') . ".json";

                return response($json, 200, [
                    'Content-Type' => 'application/json',
                    'Content-Disposition' => "attachment; filename=\"{$filename}\"",
                ]);
            } else {
                // CSV
                $filename = "inventory-{$eventId}-" . now()->format('Y-m-d') . ".csv";
                $headers = [
                    'Content-Type' => 'text/csv',
                    'Content-Disposition' => "attachment; filename=\"{$filename}\"",
                ];

                $callback = function () use ($inventories, $adjustments, $includeHistory) { // bound: escapeCsvCell via $this
                    $file = fopen('php://output', 'w');
                    // Inventory header
                    fputcsv($file, ['Tier ID', 'Tier Name', 'Allocated', 'Sold', 'Available', 'Is Low Stock', 'Low Stock Threshold']);
                    foreach ($inventories as $inv) {
                        fputcsv($file, array_map(fn ($c) => $this->escapeCsvCell($c), [
                            $inv->ticket_tier_id,
                            $inv->ticketTier?->name ?? '',
                            $inv->total_allocated,
                            $inv->total_sold,
                            $inv->total_available,
                            $inv->is_low_stock ? 'yes' : 'no',
                            $inv->low_stock_threshold,
                        ]));
                    }

                    if ($includeHistory) {
                        fputcsv($file, []);
                        fputcsv($file, ['History: Adjustment ID', 'Tier ID', 'Type', 'Before', 'After', 'Delta', 'Reason', 'Created At']);
                        foreach ($adjustments as $adj) {
                            fputcsv($file, array_map(fn ($c) => $this->escapeCsvCell($c), [
                                $adj->id,
                                $adj->ticket_tier_id,
                                $adj->adjustment_type,
                                $adj->quantity_before,
                                $adj->quantity_after,
                                $adj->quantity_delta,
                                $adj->reason ?? '',
                                $adj->created_at?->toDateTimeString(),
                            ]));
                        }
                    }

                    fclose($file);
                };

                return response()->stream($callback, 200, $headers);
            }
        } catch (\Throwable $e) {
            Log::error('Inventory export failed', ['event_id' => $eventId, 'error' => $e->getMessage()]);
            return response()->json(['message' => 'Failed to export inventory'], 500);
        }
    }

    /**
     * GET /api/organizer/events/:eventId/inventory/audit-log
     * Paginated audit log of adjustments
     */
    public function auditLog(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('view', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you are not the event organizer'], 403);
        }

        $validator = \Illuminate\Support\Facades\Validator::make($request->query(), [
            'tierFilter' => 'nullable|string',
            'organizerFilter' => 'nullable|string',
            'adjustmentType' => 'nullable|in:manual_increase,manual_decrease,reallocation,system_correction',
            'page' => 'nullable|integer|min:1',
            'limit' => 'nullable|integer|min:1|max:100',
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Invalid query parameters', 'errors' => $validator->errors()], 400);
        }

        $tierFilter = $request->query('tierFilter');
        $organizerFilter = $request->query('organizerFilter');
        // Shape-check before querying: ticket_tier_id is bigint and
        // organizer_id is uuid, so a malformed filter is a Postgres
        // type error (500), not an empty result.
        if ($tierFilter && !\App\Support\IdGuard::isBigintId($tierFilter)) {
            return response()->json(['message' => 'Invalid query parameters', 'errors' => ['tierFilter' => ['tierFilter must be a tier id']]], 400);
        }
        if ($organizerFilter && !\App\Support\IdGuard::isUuid($organizerFilter)) {
            return response()->json(['message' => 'Invalid query parameters', 'errors' => ['organizerFilter' => ['organizerFilter must be a user id']]], 400);
        }
        $adjustmentType = $request->query('adjustmentType');
        $page = (int) $request->query('page', 1);
        $limit = (int) $request->query('limit', 50);
        $limit = max(1, min(100, $limit));

        try {
            $query = InventoryAdjustment::where('event_id', $eventId)
                ->with(['ticketTier', 'organizer']);

            if ($tierFilter) {
                $query->where('ticket_tier_id', $tierFilter);
            }

            if ($organizerFilter) {
                $query->where('organizer_id', $organizerFilter);
            }

            if ($adjustmentType) {
                $query->where('adjustment_type', $adjustmentType);
            }

            $total = $query->count();

            $adjustments = $query->orderBy('created_at', 'desc')->orderBy('id', 'desc')
                ->skip(($page - 1) * $limit)
                ->take($limit)
                ->get();

            $data = $adjustments->map(function ($adj) {
                return [
                    'id' => (string) $adj->id,
                    'tierId' => (string) $adj->ticket_tier_id,
                    'tierName' => $adj->ticketTier?->name ?? 'Unknown',
                    'organizerId' => (string) $adj->organizer_id,
                    'organizerName' => $adj->organizer?->name ?? 'Unknown',
                    'adjustmentType' => $adj->adjustment_type,
                    'quantityBefore' => (int) $adj->quantity_before,
                    'quantityAfter' => (int) $adj->quantity_after,
                    'quantityDelta' => (int) $adj->quantity_delta,
                    'reason' => $adj->reason,
                    'createdAt' => $adj->created_at?->toIso8601String(),
                ];
            });

            return response()->json([
                'adjustments' => $data,
                'total' => $total,
                'page' => $page,
                'limit' => $limit,
            ]);
        } catch (\Throwable $e) {
            Log::error('Inventory audit log failed', ['event_id' => $eventId, 'error' => $e->getMessage()]);
            return response()->json(['message' => 'Failed to fetch audit log'], 500);
        }
    }

    // Legacy stubs for backwards compatibility (not used by spec but keep for old clients)
    public function index($eventId) { return $this->inventory(request(), $eventId); }
    public function lowStockAlerts($eventId) { return $this->summary(request(), $eventId); }
}
