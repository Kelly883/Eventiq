<?php

namespace App\Features\Pricing\Controllers;

use App\Http\Controllers\Controller;
use App\Models\Event;
use App\Features\Pricing\Models\PricingWindow;
use App\Features\Pricing\Resources\PricingWindowResource;
use Illuminate\Http\Request;
use Illuminate\Http\JsonResponse;

class PricingController extends Controller
{
    /**
     * GET /api/events/{event}/pricing — Attendee-facing current pricing.
     *
     * Returns only active pricing windows for a published event.
     * Grouped by ticket category (ticket tier).
     * Does not require authentication.
     */
    public function show(Request $request, $eventId): JsonResponse
    {
        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::without('analyticsEventsMetric')->find($eventId) : null;

        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        // Only expose pricing for published, public events
        if (((string) $event->status !== 'live' && (string) $event->status !== 'published')
            || ! $event->is_public) {
            return response()->json(['message' => 'Pricing not available for this event'], 404);
        }

        // Currently active windows with quantity still available — an
        // exhausted window no longer prices anything (checkout falls back
        // to early-bird/base), so it must not be displayed as current.
        // Windows pricing a draft/deactivated tier are not public either.
        $windows = PricingWindow::forEvent($eventId)
            ->active()
            ->where('price', '>', 0)
            ->where(function ($q) {
                $q->whereNull('quantity_limit')
                    ->orWhereRaw('quantity_sold < quantity_limit');
            })
            ->where(function ($q) {
                $q->whereNull('ticket_category_id')
                    ->orWhereExists(function ($exists) {
                        $exists->selectRaw('1')
                            ->from('ticket_tiers')
                            ->whereColumn('ticket_tiers.id', 'pricing_windows.ticket_category_id')
                            ->where('ticket_tiers.status', 'published')
                            ->where('ticket_tiers.is_active', true)
                            ->whereNull('ticket_tiers.deleted_at');
                    });
            })
            ->with(['ticketTier'])
            ->prioritized()
            // Bounded public payload (audit #60).
            ->limit(200)
            ->get();

        // Group by ticket category
        $grouped = $windows->groupBy('ticket_category_id')->map(function ($group) {
            return PricingWindowResource::collection($group);
        });

        // Effective price per tier (window > early-bird > base) — the same
        // resolver checkout charges with, so display cannot drift.
        $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
        // Publicly visible tiers only -- draft/deactivated tier prices
        // must not leak through effective_pricing.
        // Bounded tiers + only not-yet-expired active windows
        // eager-loaded (audit #60); creation caps keep the total
        // per event bounded as well.
        $effectivePricing = $event->ticketTiers()->publiclyVisible()
            ->with(['pricingWindows' => fn ($q) => $q
                ->where('is_active', true)
                ->where('price', '>', 0)
                ->where('end_date_time', '>=', now())
                ->orderBy('start_date_time')])
            ->orderBy('tier_order')->orderBy('id')
            ->limit(100)
            ->get()->mapWithKeys(function ($tier) use ($pricing) {
            $quote = $pricing->resolve($tier, 1);

            // PRD step 141: current price, next price, quantity available
            // per category. Next = earliest future active window that
            // still has quantity; quantity is the winning window's
            // remaining allocation (null = uncapped / not window-priced).
            $next = $tier->pricingWindows
                ->filter(fn ($w) => $w->is_active
                    && ! $w->deleted_at
                    && (float) $w->price > 0
                    && $w->start_date_time->gt(now())
                    && ($w->quantity_limit === null || $w->quantity_sold < $w->quantity_limit))
                ->sortBy('start_date_time')
                ->first();

            return [(string) $tier->id => [
                'ticket_tier_id' => $tier->id,
                'price' => $quote['price'],
                'current_price' => $quote['price'],
                'source' => $quote['source'],
                'pricing_window_id' => $quote['window']?->id,
                'quantity_available' => $quote['window']?->available_quantity,
                'next_price' => $next ? (float) $next->price : null,
                'next_pricing_window_id' => $next?->id,
                'next_price_starts_at' => $next?->start_date_time,
            ]];
        });

        return response()->json([
            'event_id' => (string) $event->id,
            'event_title' => $event->title,
            'status' => $event->status,
            'pricing_windows' => $grouped,
            'total_windows' => $windows->count(),
            'effective_pricing' => $effectivePricing,
        ]);
    }
}
