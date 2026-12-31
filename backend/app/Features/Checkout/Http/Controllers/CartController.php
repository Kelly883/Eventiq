<?php

namespace App\Features\Checkout\Http\Controllers;

use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Ticket;
use App\Http\Controllers\Controller;
use App\Models\TicketTier;
use App\Features\Inventory\Models\TicketInventory;
use Illuminate\Database\QueryException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

class CartController extends Controller
{
    const CART_SESSION_KEY = 'cart_items';

    /**
     * GET /api/cart - returns the authenticated user's persisted cart items.
     */
    public function index(Request $request)
    {
        // Session exists only on stateful frontend requests now
        // (no unconditional StartSession — forged-cookie bypass fix);
        // bearer-only callers simply have no server-side cart.
        $cart = $request->hasSession()
            ? $request->session()->get(self::CART_SESSION_KEY, [])
            : [];

        return response()->json(['data' => $cart]);
    }

    /**
     * PUT /api/cart - persists the authenticated user's cart items to the session.
     */
    public function update(Request $request)
    {
        $validated = $request->validate([
            // Bounded like cart/verify (50 lines / 1000 per line): an
            // unbounded array/quantity was stored in the session and
            // echoed back, repeatable without a route throttle.
            'cart' => ['required', 'array', 'max:50'],
            'cart.*' => ['array'],
            // Tier ids are integers from the API (buildCartItem sends
            // tier.id as-is); requiring string 422'd every real cart
            // sync ("We could not update your cart").
            'cart.*.ticketTierId' => ['sometimes', 'integer'],
            'cart.*.ticket_tier_id' => ['sometimes', 'integer'],
            'cart.*.event_id' => ['sometimes', 'nullable', 'integer'],
            'cart.*.eventId' => ['sometimes', 'nullable', 'integer'],
            'cart.*.id' => ['sometimes', 'string', 'max:128'],
            'cart.*.currency' => ['sometimes', 'nullable', 'string', 'max:8'],
            'cart.*.eventTitle' => ['sometimes', 'nullable', 'string', 'max:255'],
            'cart.*.title' => ['sometimes', 'nullable', 'string', 'max:255'],
            'cart.*.name' => ['sometimes', 'nullable', 'string', 'max:255'],
            'cart.*.tierName' => ['sometimes', 'nullable', 'string', 'max:255'],
            'cart.*.eventDate' => ['sometimes', 'nullable', 'string', 'max:64'],
            'cart.*.eventVenue' => ['sometimes', 'nullable', 'string', 'max:255'],
            'cart.*.eventTimezone' => ['sometimes', 'nullable', 'string', 'max:64'],
            'cart.*.quantity' => ['sometimes', 'integer', 'min:1', 'max:1000'],
            'cart.*.unitPrice' => ['sometimes', 'numeric', 'min:0', 'max:100000000'],
        ]);

        // Audit #36 residual: 'cart.*' => array let unvalidated extra
        // keys (arbitrarily large/nested) ride into the session and
        // back out in the response. Persist/echo only the allowlisted
        // line fields buildCartItem/TicketTierCard actually send --
        // every one is length/value bounded above, so the stored
        // payload is bounded by 50 lines x those caps.
        $allowed = array_flip([
            'ticketTierId', 'ticket_tier_id', 'event_id', 'eventId', 'id',
            'currency', 'eventTitle', 'title', 'name', 'tierName',
            'eventDate', 'eventTimezone', 'eventVenue', 'quantity', 'unitPrice',
        ]);
        $cart = array_map(
            fn ($item) => array_intersect_key(is_array($item) ? $item : [], $allowed),
            $validated['cart'],
        );

        if ($request->hasSession()) {
            $request->session()->put(self::CART_SESSION_KEY, $cart);
        }

        return response()->json(['data' => $cart, 'message' => 'Cart saved.']);
    }

    /**
     * POST /api/cart/verify - guest-safe re-check of prices, eligibility,
     * limits and availability against the database before checkout, so a
     * stale cart (price changed, tier sold out, sale ended) is caught
     * before payment. Public + throttled (route), returns no sensitive
     * data: only the caller's own cart lines priced server-side. When a
     * bearer token is present, max_per_customer also counts tickets the
     * user already holds; guests are checked against the cart alone.
     * One order = one event: mixed-event carts are rejected (422).
     */
    public function verify(Request $request, \App\Features\Checkout\Services\CartValidationService $validator)
    {
        $validated = $request->validate([
            'items' => ['required', 'array', 'min:1', 'max:50'],
            'items.*.ticket_tier_id' => ['required', 'integer'],
            'items.*.quantity' => ['required', 'integer', 'min:1', 'max:1000'],
            'event_id' => ['nullable', 'integer'],
            'card_number' => ['prohibited'], 'cardNumber' => ['prohibited'],
            'cvv' => ['prohibited'], 'cvc' => ['prohibited'], 'pan' => ['prohibited'],
        ]);

        try {
            $result = $validator->validate(
                $validated['items'],
                $request->user(),
                isset($validated['event_id']) ? (int) $validated['event_id'] : null,
            );
        } catch (QueryException $e) {
            // Never an opaque 500 for a price/availability check:
            // log the REAL sqlstate/query (prod 2026-12-28 verify
            // 500 window was undiagnosable from the response) and
            // return a retryable 503 with no items payload, so
            // the frontend shows its retry banner instead of
            // treating the cart as invalid. Prices are re-checked
            // at checkout regardless; nothing is charged here.
            Log::error('cart_verify.failed', [
                'sqlstate' => (string) ($e->errorInfo[0] ?? $e->getCode()),
                'query' => $e->getSql(),
                'error' => $e->getMessage(),
            ]);

            return response()->json([
                'message' => 'We could not verify prices and availability just now. Please retry.',
            ], 503);
        }

        return response()->json([
            'valid' => $result['valid'],
            'items' => $result['lines'],
            // PRD step 147 shape: explicit errors array (per-line
            // valid/reason above remains the canonical detail).
            'errors' => collect($result['errors'])
                ->map(fn ($reason, $tierId) => [
                    'ticket_tier_id' => (int) $tierId,
                    'reason' => $reason,
                    'message' => $reason,
                ])->values(),
            'total' => $result['total'],
            'currency' => $result['currency'],
            'event_id' => $result['event_id'],
            'price_breakdown' => [
                'subtotal' => $result['total'],
                'tax' => 0.0,
                'discount' => 0.0,
                'total' => $result['total'],
                'currency' => $result['currency'],
            ],
        ], $result['valid'] ? 200 : 422);
    }
}
