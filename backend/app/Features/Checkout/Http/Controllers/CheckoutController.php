<?php

namespace App\Features\Checkout\Http\Controllers;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Services\CartValidationService;
use App\Features\Checkout\Services\TierInventoryReservationService;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Http\Controllers\Controller;
use App\Models\TicketTier;
use App\Support\AbortedConnectionGuard;
use Illuminate\Database\QueryException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class CheckoutController extends Controller
{
    public function __construct(
        private PaystackService $paystack,
        private FlutterwaveService $flutterwave,
        private \App\Services\FraudScorer $fraudScorer,
        private CartValidationService $cartValidator,
        private TierInventoryReservationService $inventory,
    ) {
    }

    /**
     * POST /api/checkout/create-payment-intent
     *
     * Creates a pending order (reserving tier inventory + any pricing
     * window quantity atomically), then initializes the transaction with
     * the chosen gateway (paystack|flutterwave) or charges a saved
     * payment method. One order = one event: every tier must belong to
     * event_id. Idempotency keys are scoped per user. A replay must
     * carry an EQUIVALENT payload (event/items/gateway-or-method/
     * save-consent) or it is a 409 — a reused key must never silently
     * return a different purchase. An equivalent replay of a pending
     * or paid order returns it without a new charge; an equivalent
     * replay of a TERMINAL non-paid order (failed/expired/abandoned/
     * cancelled — e.g. a declined saved-method charge) supersedes it
     * with a fresh attempt under the same key, so a decline is not a
     * permanent retry trap. A concurrent same-key request loses the
     * unique-constraint race and replays the winner.
     */
    public function createPaymentIntent(Request $request)
    {
        $validated = $request->validate([
            'event_id' => ['required', 'integer', 'exists:events,id'],
            'gateway' => ['required_without:payment_method_id', 'nullable', 'in:paystack,flutterwave'],
            'payment_method_id' => ['nullable', 'uuid'],
            'save_payment_method' => ['nullable', 'boolean'],
            'items' => ['required', 'array', 'min:1', 'max:50'],
            'items.*.ticket_tier_id' => ['required', 'integer'],
            'items.*.quantity' => ['required', 'integer', 'min:1', 'max:1000'],
            'idempotency_key' => ['nullable', 'string', 'max:255'],
            // PRD 285 PCI: raw card data must never reach this server;
            // reject it outright instead of silently ignoring it.
            'card_number' => ['prohibited'], 'cardNumber' => ['prohibited'],
            'cvv' => ['prohibited'], 'cvc' => ['prohibited'], 'pan' => ['prohibited'],
        ]);

        $user = $request->user();
        $idempotencyKey = $validated['idempotency_key'] ?? null;

        // Idempotent replay first: no fraud re-score, no new charge —
        // subject to payload equivalence and the terminal-supersede
        // rule documented above.
        if ($idempotencyKey) {
            $existing = $this->findByIdempotencyKey($user->id, $idempotencyKey);
            if ($existing) {
                if (! $this->payloadMatchesOrder($existing, $validated)) {
                    return response()->json([
                        'message' => 'Idempotency key was already used with a different checkout payload.',
                        'reason' => 'idempotency_payload_mismatch',
                    ], 409);
                }
                if (in_array($existing->status, ['failed', 'expired', 'abandoned', 'cancelled'], true)) {
                    $winner = $this->supersedeTerminalOrder($existing, $user->id, $idempotencyKey);
                    if ($winner) {
                        // A concurrent retry already superseded it.
                        return $this->payloadMatchesOrder($winner, $validated)
                            ? $this->replayResponse($winner, $user)
                            : response()->json([
                                'message' => 'Idempotency key was already used with a different checkout payload.',
                                'reason' => 'idempotency_payload_mismatch',
                            ], 409);
                    }
                    // Superseded: fall through and create the fresh
                    // attempt under the same key.
                } else {
                    return $this->replayResponse($existing, $user);
                }
            }
        }

        $savedMethod = null;
        if (! empty($validated['payment_method_id'])) {
            $savedMethod = \App\Features\Payment\Models\PaymentMethod::forUser($user->id)
                ->whereKey($validated['payment_method_id'])->first();
            if (! $savedMethod) {
                throw ValidationException::withMessages([
                    'payment_method_id' => 'Payment method not found.',
                ]);
            }
            if (! empty($validated['gateway']) && $validated['gateway'] !== $savedMethod->gateway->value) {
                throw ValidationException::withMessages([
                    'gateway' => 'Gateway does not match the saved payment method.',
                ]);
            }
            $validated['gateway'] = $savedMethod->gateway->value;
        }

        // Eligibility / limits / server pricing (same check cart verify ran).
        $check = $this->cartValidator->validate($validated['items'], $user, (int) $validated['event_id']);
        if (! $check['valid']) {
            throw ValidationException::withMessages([
                'items' => array_values($check['errors']),
            ]);
        }

        $reference = 'ord_' . Str::uuid();

        $fraudScore = $this->fraudScorer->score([
            'user_id' => $user->id,
            'email' => $user->email,
            'ip_address' => $request->ip(),
            'event_id' => $validated['event_id'],
            'amount' => $check['total'],
        ]);

        Log::info('CheckoutController: Fraud score result', [
            'user_id' => $user->id,
            'order_reference' => $reference,
            'risk_level' => $fraudScore['risk_level'],
            'action' => $fraudScore['action'],
            'score' => $fraudScore['score'],
        ]);

        if ($fraudScore['action'] === 'review') {
            Log::warning('CheckoutController: High-risk transaction blocked', [
                'user_id' => $user->id,
                'order_reference' => $reference,
                'fraud_score' => $fraudScore,
            ]);

            // Persist the blocked check (no order exists yet, so order_id
            // is null) so it lands in the admin review queue. Fail-closed:
            // if persistence fails the request errors rather than letting
            // an unrecorded high-risk checkout proceed or vanish.
            $this->persistFraudCheck($fraudScore, $user, null, $reference, $validated['gateway'], (float) $check['total'], $check['currency'], $request->ip(), (int) $validated['event_id']);

            return response()->json([
                'message' => 'Transaction blocked due to suspicious activity. Please contact support.',
                'reason' => 'high_risk',
                'risk_score' => $fraudScore['score'],
                'risk_level' => $fraudScore['risk_level'],
                'flags' => $fraudScore['flags'],
            ], 403);
        }

        $requiresVerification = $fraudScore['action'] === 'monitor';

        // AUTOCOMMIT ESSENTIAL PATH (prod 2026-12-28 15:34 UTC):
        // fraud approve, then inside DB::transaction the FIRST
        // statement (ticket_tiers ... FOR UPDATE) logged success
        // and the SECOND (events eager load) failed 25P02 on all
        // 3 whole-transaction retries. Same shape as publish
        // (insert events ok, insert tiers 25P02) and become-
        // organizer: on the Neon pooler (PgBouncer transaction
        // mode, host *-pooler.*.neon.tech) an explicit multi-
        // statement transaction can arrive/become aborted
        // server-side between statements with no PHP/SQL in
        // between and no primary error ever surfaced. Retrying
        // the transaction therefore cannot heal it.
        //
        // So checkout no longer opens an explicit transaction at
        // all — the publish-fix3 pattern that worked live. Every
        // essential statement is its own implicit transaction:
        //  - event + tiers are preloaded autocommit, explicit
        //    columns, NO eager load and NO lockForUpdate (a row
        //    lock outside a transaction is meaningless, and the
        //    FOR UPDATE was the statement after which the abort
        //    surfaced);
        //  - inventory + pricing-window reservations are single
        //    conditional UPDATEs (atomic, never oversell) — they
        //    never needed the surrounding transaction;
        //  - order / fraud / items are plain inserts; any
        //    failure compensates in reverse (release
        //    reservations, delete items/fraud/order) so no
        //    partial order or leaked reservation survives;
        //  - the Tier 0 sales cap is checked before creation
        //    and re-checked after (own pending order counted):
        //    a concurrent checkout that pushed gross over the
        //    cap causes this order to compensate + 422 rather
        //    than silently overshoot. Without the organizer row
        //    lock two simultaneous checkouts can both be
        //    refused in that race — safe direction for a cap.
        // Whole-attempt retry on aborted/connection states is
        // kept: compensation runs first, the idempotency
        // key/reference are reused, and no gateway call has
        // happened yet, so a fresh attempt cannot double-charge.
        // Query trail is logged per attempt so the primary
        // error is never masked again.
        $order = null;
        $total = null;
        for ($attempt = 1; $attempt <= 3; $attempt++) {
        DB::enableQueryLog();
        $reservedLines = [];
        $createdOrder = null;
        try {
            // Preload autocommit, explicit columns, no eager load
            // inside any transaction (there is none).
            $event = \App\Models\Event::query()
                ->select(['id', 'organizer_id', 'status', 'is_public',
                    'start_datetime', 'end_datetime', 'deleted_at'])
                ->find((int) $validated['event_id']);
            $tierIds = collect($validated['items'])
                ->pluck('ticket_tier_id')->map(fn ($id) => (int) $id)
                ->unique()->sort()->values()->all();
            $freshTiers = TicketTier::query()
                ->select(['id', 'event_id', 'name', 'price',
                    'early_bird_price', 'early_bird_end_date',
                    'quantity', 'sold_count', 'min_purchase',
                    'max_purchase', 'max_per_customer',
                    'sales_start_date', 'sales_end_date', 'status',
                    'currency', 'is_active', 'is_visible', 'deleted_at'])
                ->whereIn('id', $tierIds)->orderBy('id')->get();
            foreach ($freshTiers as $tier) {
                // Attach the preloaded event so validation never
                // lazy/eager-loads it.
                $tier->setRelation('event', $event);
            }

            $check = $this->cartValidator->validate(
                $validated['items'], $user, (int) $validated['event_id'], $freshTiers
            );
            if (! $check['valid']) {
                throw ValidationException::withMessages([
                    'items' => array_values($check['errors']),
                ]);
            }

            $tiersById = $freshTiers->keyBy('id');
            $lineItems = [];
            foreach ($check['lines'] as $line) {
                $tier = $tiersById->get($line['ticket_tier_id']);

                // Atomic inventory reservation: conditional UPDATE
                // on sold_count, never oversells; unlimited fits.
                if (! $this->inventory->reserve($tier->id, $line['quantity'])) {
                    throw ValidationException::withMessages([
                        'items' => "{$tier->name} just sold out. Please review your cart.",
                    ]);
                }
                $reserved = [
                    'tier' => $tier,
                    'quantity' => $line['quantity'],
                    'unit_price' => null,
                    'pricing_window_id' => null,
                    'pricing_window_reserved' => false,
                    'pricing_window' => null,
                ];
                $reservedLines[] = &$reserved;

                // Pricing-window quantity likewise reserved now
                // (price locks at order creation); an exhausted
                // window re-prices instead of overselling.
                $quote = app(\App\Features\Pricing\Services\EffectivePricingService::class)
                    ->resolveAndReserve($tier, $line['quantity']);
                $reserved['unit_price'] = $quote['price'];
                $reserved['pricing_window_id'] = $quote['window']?->id;
                $reserved['pricing_window_reserved'] = $quote['reserved'];
                $reserved['pricing_window'] = $quote['window'];
                $lineItems[] = $reserved;
                unset($reserved);
            }

            $total = round(array_sum(array_map(
                fn ($l) => $l['unit_price'] * $l['quantity'], $lineItems
            )), 2);

            // Tier 0 sales cap (see header comment): checked
            // pre-creation and re-checked post-creation.
            $verification = null;
            $eventOrganizer = null;
            if ($event?->organizer_id) {
                $eventOrganizer = \App\Models\Organizer::whereKey($event->organizer_id)->first();
                if ($eventOrganizer) {
                    $verification = app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class);
                    if ($verification->wouldExceedSalesCap($eventOrganizer, (int) round($total * 100))) {
                        throw ValidationException::withMessages([
                            'sales_cap' => [
                                'Ticket sales for this event are paused: the organizer has reached the '
                                .'unverified-organizer sales limit of '
                                .number_format($verification->salesCapMinor() / 100, 2)
                                .' '.config('organizer.currency', 'NGN')
                                .'. Sales resume once the organizer completes verification.',
                            ],
                        ]);
                    }
                }
            }

            $createdOrder = Order::create([
                'user_id' => $user->id,
                'event_id' => $validated['event_id'],
                'status' => 'pending',
                'total_amount' => $total,
                'subtotal' => $total,
                'tax_amount' => 0,
                'discount_amount' => 0,
                'currency' => $check['currency'],
                'payment_gateway' => $validated['gateway'],
                'payment_intent_id' => $reference,
                'ip_address' => request()->ip(),
                'idempotency_key' => $idempotencyKey,
                'save_payment_method' => (bool) ($validated['save_payment_method'] ?? false),
            ]);
            $order = $createdOrder;

            // Audit #104: the event may have been deleted/cancelled
            // after cart validation (organizer destroy races
            // checkout). Re-check now that the order exists;
            // throwing compensates the attempt (order removed,
            // reservations released) instead of leaving a paid
            // order on a deleted event. Destroy's conditional
            // delete + post-delete recheck is the other half.
            $eventNow = DB::table('events')
                ->where('id', (int) $validated['event_id'])
                ->first(['status', 'deleted_at']);
            if (! $eventNow || $eventNow->deleted_at !== null || $eventNow->status !== 'published') {
                throw ValidationException::withMessages([
                    'items' => ['This event is no longer available for ticket sales.'],
                ]);
            }

            if ($verification && $eventOrganizer
                && $verification->wouldExceedSalesCap($eventOrganizer, 0)) {
                throw ValidationException::withMessages([
                    'sales_cap' => [
                        'Ticket sales for this event are paused: the organizer has reached the '
                        .'unverified-organizer sales limit of '
                        .number_format($verification->salesCapMinor() / 100, 2)
                        .' '.config('organizer.currency', 'NGN')
                        .'. Sales resume once the organizer completes verification.',
                    ],
                ]);
            }

            // Persist every scored checkout against the real
            // order. Fail-closed: if persistence fails,
            // compensation removes the order rather than
            // proceeding unrecorded. No savepoint needed — there
            // is no surrounding transaction to poison.
            $this->persistFraudCheck($fraudScore, $user, $order->id, $reference, $validated['gateway'], $total, $check['currency'], request()->ip(), (int) $validated['event_id']);

            foreach ($lineItems as $line) {
                OrderItem::create([
                    'order_id' => $order->id,
                    'ticket_tier_id' => $line['tier']->id,
                    'quantity' => $line['quantity'],
                    'unit_price' => $line['unit_price'],
                    'pricing_window_id' => $line['pricing_window_id'],
                    'pricing_window_reserved' => $line['pricing_window_reserved'],
                    'inventory_reserved' => true,
                ]);
            }

            // max_per_customer race recheck: validation counted
            // owned+pending before this order existed, so concurrent
            // checkouts could both pass. Now this order's items count
            // (and so does a concurrent winner's); over-limit throws
            // and compensation removes the order/reservations.
            $limitError = $this->cartValidator->perCustomerLimitExceeded(
                $user,
                array_map(fn ($l) => $l['tier'], $lineItems)
            );
            if ($limitError !== null) {
                throw ValidationException::withMessages(['items' => $limitError]);
            }

            DB::disableQueryLog();
            DB::flushQueryLog();
            break;
        } catch (\Throwable $e) {
            // On an aborted/connection state, clear the poisoned
            // connection FIRST so compensation statements can
            // actually run instead of 25P02ing best-effort.
            if ($e instanceof QueryException
                && in_array((string) ($e->errorInfo[0] ?? $e->getCode()),
                    ['25P02', '40001', '40P01', '57P01', '08006', '08003'], true)) {
                try {
                    while (DB::transactionLevel() > 0) {
                        DB::rollBack();
                    }
                    AbortedConnectionGuard::clear('checkout compensation', (string) $user->id);
                } catch (\Throwable) {
                }
            }
            // Compensate in reverse: no partial order, no leaked
            // reservation, whatever failed (validation after
            // reserving, cap re-check, fraud persist, item
            // insert, connection state).
            $this->compensateCheckoutAttempt($createdOrder, $reservedLines);
            $order = null;

            if (! $e instanceof QueryException) {
                DB::disableQueryLog();
                DB::flushQueryLog();
                throw $e;
            }
            $sqlstate = (string) ($e->errorInfo[0] ?? $e->getCode());
            Log::error('checkout.query_trail', [
                'attempt' => $attempt,
                'order_reference' => $reference,
                'sqlstate' => $sqlstate,
                'failing_sql' => $e->getSql(),
                'error' => $e->getMessage(),
                'preceding_queries' => array_slice(array_column(
                    DB::getQueryLog(), 'query'
                ), -12),
            ]);
            DB::disableQueryLog();
            DB::flushQueryLog();
            $isAbortedState = in_array($sqlstate, [
                '25P02', '40001', '40P01', '57P01', '08006', '08003',
            ], true) || str_contains($e->getMessage(), 'deadlock detected');
            if ($isAbortedState && $attempt < 3) {
                while (DB::transactionLevel() > 0) {
                    DB::rollBack();
                }
                AbortedConnectionGuard::clear('checkout retry', (string) $user->id);
                continue;
            }
            // Concurrent same-key checkout won the unique(user_id,
            // idempotency_key) race: replay its order, never 500/double-charge.
            if ($idempotencyKey && $this->isUniqueViolation($e)) {
                for ($poll = 0; $poll < 5; $poll++) {
                    $winner = $this->findByIdempotencyKey($user->id, $idempotencyKey);
                    if ($winner) {
                        return $this->payloadMatchesOrder($winner, $validated)
                            ? $this->replayResponse($winner, $user)
                            : response()->json([
                                'message' => 'Idempotency key was already used with a different checkout payload.',
                                'reason' => 'idempotency_payload_mismatch',
                            ], 409);
                    }
                    usleep(50_000);
                }
            }
            throw $e;
        }
        }

        if ($savedMethod) {
            try {
                $charge = app(\App\Features\Payment\Services\SavedPaymentMethodChargeService::class)->charge(
                    $user, $savedMethod, (int) round($total * 100), $order->currency,
                    $reference, $order, $idempotencyKey
                );
            } catch (ValidationException $e) {
                $order->update(['status' => 'failed']);
                throw $e;
            }

            if ($charge['status'] === 'success') {
                $order->update(['status' => 'completed']);
                app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->fulfil($order->fresh());
                app(\App\Features\Delivery\Services\TicketResendService::class)
                    ->dispatchPurchaseEmail($order->fresh());
            } elseif ($charge['status'] === 'failed') {
                $order->update(['status' => 'failed']);
            }

            return response()->json($this->orderPayload($order->fresh(), [
                'payment_id' => $charge['payment']->id,
                'reference' => $reference,
                'gateway' => $validated['gateway'],
                'gateway_data' => null,
                'saved_payment_method' => true,
                'charge_status' => $charge['status'],
                'requires_action' => $charge['requires_action'],
                'action' => $charge['action'],
                'message' => $charge['message'],
                'requires_additional_verification' => $requiresVerification,
            ]), $charge['status'] === 'failed' ? 402 : 200);
        }

        return $this->initializeGateway($order, $user, $requiresVerification);
    }

    /**
     * Reverse an autocommit checkout attempt: delete items /
     * fraud row / order, release pricing-window and inventory
     * reservations. Best-effort per step (each logged) so one
     * failing cleanup cannot strand the rest; idempotent enough
     * for the retry loop — a second call finds nothing.
     */
    private function compensateCheckoutAttempt(?Order $order, array $reservedLines): void
    {
        if ($order) {
            foreach ([
                fn () => OrderItem::where('order_id', $order->id)->delete(),
                // fraud_events hard deletes are trigger-blocked
                // (immutable audit): archive + detach instead.
                fn () => \App\Features\Fraud\Models\FraudEvent::where('order_id', $order->id)
                    ->update(['is_archived' => true, 'archived_at' => now(), 'order_id' => null]),
                fn () => Order::whereKey($order->id)->delete(),
            ] as $step) {
                try {
                    $step();
                } catch (\Throwable $cleanupError) {
                    Log::error('checkout.compensation_failed', [
                        'order_id' => $order->id,
                        'error' => $cleanupError->getMessage(),
                    ]);
                }
            }
        }
        foreach (array_reverse($reservedLines) as $line) {
            try {
                if (! empty($line['pricing_window_reserved']) && ! empty($line['pricing_window'])) {
                    $line['pricing_window']->decrementSold((int) $line['quantity']);
                }
            } catch (\Throwable $cleanupError) {
                Log::error('checkout.compensation_failed', [
                    'pricing_window_id' => $line['pricing_window_id'] ?? null,
                    'error' => $cleanupError->getMessage(),
                ]);
            }
            try {
                $this->inventory->releaseReservation((int) $line['tier']->id, (int) $line['quantity']);
            } catch (\Throwable $cleanupError) {
                Log::error('checkout.compensation_failed', [
                    'ticket_tier_id' => $line['tier']->id,
                    'error' => $cleanupError->getMessage(),
                ]);
            }
        }
    }

    /** Initialize (or resume) the gateway transaction for a pending order. */
    private function initializeGateway(Order $order, $user, bool $requiresVerification = false)
    {
        $gatewayService = $order->payment_gateway === 'paystack' ? $this->paystack : $this->flutterwave;
        $reference = $order->payment_intent_id;

        try {
            $gatewayData = $gatewayService->initializeTransaction([
                'email' => $user->email,
                'amount' => (float) $order->total_amount,
                'currency' => strtoupper((string) ($order->currency ?? 'NGN')),
                'reference' => $reference,
                'callback_url' => rtrim(config('app.frontend_url'), '/') . '/checkout/callback?' . http_build_query([
                    'orderId' => $order->id,
                ]),
                'metadata' => ['order_id' => $order->id],
            ]);
        } catch (\Throwable $e) {
            // Gateway call failed - mark failed (releasing reservations via
            // the order observer) rather than leaving it pending forever.
            $order->update(['status' => 'failed']);
            Log::error('CheckoutController: gateway initialization failed for order ' . $order->id . ': ' . $e->getMessage());

            return response()->json(['message' => 'Unable to initialize payment. Please try again.'], 502);
        }

        Payment::firstOrCreate(
            ['payment_intent_id' => $reference],
            [
                'order_id' => $order->id,
                'user_id' => $user->id,
                'event_id' => $order->event_id,
                'gateway_reference' => $reference,
                'amount' => $order->total_amount,
                'currency' => $order->currency,
                'status' => 'pending',
                'gateway' => $order->payment_gateway,
                // Buyer email on the payment row itself: admin
                // payments/reconciliation read it from here, and
                // only the webhook-created fallback row set it —
                // the normal checkout row showed Buyer blank.
                'customer_email' => $user->email,
                'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($gatewayData),
            ]
        );

        return response()->json($this->orderPayload($order->fresh(), [
            'reference' => $reference,
            'gateway' => $order->payment_gateway,
            'gateway_data' => $gatewayData,
            'requires_additional_verification' => $requiresVerification,
        ]));
    }

    /** Write the fraud_events row for a scored checkout. Throws on failure. */
    private function persistFraudCheck(array $fraudScore, $user, ?string $orderId, string $reference, string $gateway, float $amount, ?string $currency, ?string $ip, ?int $eventId): void
    {
        \App\Features\Fraud\Models\FraudEvent::create([
            'order_id' => $orderId,
            'user_id' => $user->id,
            'user_email' => $user->email,
            'event_id' => $eventId,
            'fraud_type' => 'checkout_risk_check',
            'risk_score' => $fraudScore['score'],
            'risk_level' => $fraudScore['risk_level'],
            'detection_method' => 'rule_based',
            'fraud_factors' => $fraudScore['factors'] ?? [],
            'status' => $fraudScore['status'],
            'amount' => $amount,
            'currency' => $currency,
            'payment_gateway' => $gateway,
            'payment_intent_id' => $reference,
            'ip_address' => $ip,
            'source' => 'checkout',
            'automated_action_taken' => $fraudScore['decision'],
            'detected_at' => now(),
        ]);
    }

    /**
     * Is this request the same purchase the idempotency key first
     * created? Event, item multiset, gateway/saved-method and
     * save-consent must all match; anything else is a key reuse
     * with a different payload (409), never a silent replay of a
     * different order.
     */
    private function payloadMatchesOrder(Order $order, array $validated): bool
    {
        if ((int) $order->event_id !== (int) $validated['event_id']) {
            return false;
        }
        if ((bool) $order->save_payment_method !== (bool) ($validated['save_payment_method'] ?? false)) {
            return false;
        }

        $normalize = fn ($items) => collect($items)
            ->map(fn ($i) => (int) $i['ticket_tier_id'] . 'x' . (int) $i['quantity'])
            ->sort()->values()->all();
        $existingItems = $order->items()->get()
            ->map(fn ($i) => ['ticket_tier_id' => $i->ticket_tier_id, 'quantity' => $i->quantity])
            ->all();
        if ($normalize($existingItems) !== $normalize($validated['items'])) {
            return false;
        }

        if (! empty($validated['payment_method_id'])) {
            $paymentMethodId = Payment::where('order_id', $order->id)
                ->whereNotNull('payment_method_id')->value('payment_method_id');
            if ((string) $paymentMethodId !== (string) $validated['payment_method_id']) {
                return false;
            }
        } elseif (! empty($validated['gateway'])) {
            if (strtolower((string) $order->payment_gateway) !== strtolower((string) $validated['gateway'])) {
                return false;
            }
            // A saved-method order replayed as a gateway checkout
            // (or vice versa) is a different payload.
            if (Payment::where('order_id', $order->id)->whereNotNull('payment_method_id')->exists()) {
                return false;
            }
        }

        return true;
    }

    /**
     * Free the idempotency key from a terminal non-paid order so an
     * equivalent retry creates a fresh attempt. The old order (and
     * its payments) keep a suffixed key for audit. Returns the
     * concurrent winner order when another retry superseded first,
     * or null when this request may proceed to create.
     */
    private function supersedeTerminalOrder(Order $existing, $userId, string $key): ?Order
    {
        // Autocommit conditional claim, no DB::transaction +
        // lockForUpdate (aborts SQLSTATE 25P02 on the Neon pooler).
        // The claim UPDATE only lands while the order still holds
        // this exact key, is still terminal non-paid, and has no
        // successful/refund-pending payment (a refund in flight on
        // the old attempt must not be superseded into a second
        // charge) - so exactly one concurrent retry supersedes.
        AbortedConnectionGuard::clear('checkout.supersede', (string) $userId);
        $suffix = '#superseded#' . $existing->id;
        $claimed = Order::whereKey($existing->id)
            ->where('idempotency_key', $key)
            ->whereIn('status', ['failed', 'expired', 'abandoned', 'cancelled'])
            ->whereDoesntHave('payments', fn ($q) => $q->whereIn('status', ['success', 'refund_pending']))
            ->update([
                'idempotency_key' => substr($key, 0, max(1, 255 - strlen($suffix))) . $suffix,
                'updated_at' => now(),
            ]);

        if ($claimed !== 1) {
            $current = Order::whereKey($existing->id)->first();
            if (! $current || $current->idempotency_key !== $key) {
                return $this->findByIdempotencyKey($userId, $key);
            }

            return $current; // state changed under us: replay it
        }

        // Free the key on the old attempt's payments too, or a
        // saved-method retry would find the declined payment by
        // key and replay it forever. If this fails, compensate by
        // restoring the order key so the whole supersede can be
        // retried cleanly instead of half-applied.
        try {
            Payment::where('order_id', $existing->id)
                ->where('idempotency_key', $key)
                ->update(['idempotency_key' => substr($key, 0, 60) . '#superseded#' . substr((string) $existing->id, 0, 8)]);
        } catch (\Throwable $e) {
            AbortedConnectionGuard::clear('checkout.supersede_compensate', (string) $userId);
            Order::whereKey($existing->id)
                ->where('idempotency_key', substr($key, 0, max(1, 255 - strlen($suffix))) . $suffix)
                ->update(['idempotency_key' => $key, 'updated_at' => now()]);
            throw $e;
        }

        return null;
    }

    private function findByIdempotencyKey($userId, string $key): ?Order
    {
        return Order::where('user_id', $userId)
            ->where('idempotency_key', $key)
            ->first();
    }

    /**
     * Replay an existing order for a repeated idempotency key, whatever
     * state it reached. A pending order with no payment row yet (crash
     * between order creation and gateway init) is resumed by initializing
     * the gateway with the same reference; every other state returns the
     * existing order/payment untouched — never a new charge.
     */
    private function replayResponse(Order $order, $user)
    {
        $payment = Payment::where('order_id', $order->id)->latest()->first();

        if ($order->status === 'pending' && ! $payment) {
            return $this->initializeGateway($order, $user);
        }

        $chargeStatus = $payment
            ? match ($payment->status?->value ?? (string) $payment->status) {
                'success' => 'success',
                'failed', 'cancelled', 'abandoned' => 'failed',
                default => 'pending',
            }
            : null;

        return response()->json($this->orderPayload($order, [
            'payment_id' => $payment?->id,
            'reference' => $order->payment_intent_id,
            'gateway' => $order->payment_gateway,
            'gateway_data' => $order->status === 'pending' ? $payment?->gateway_response : null,
            'charge_status' => $chargeStatus,
            'idempotent' => true,
        ]));
    }

    /** Order + items + server total/currency/breakdown for the frontend. */
    private function orderPayload(Order $order, array $extra = []): array
    {
        $order->loadMissing('items.ticketTier');
        $total = (float) $order->total_amount;
        // PRD steps 147-148 vocabulary alongside the canonical
        // snake_case contract the frontend consumes. No clientSecret:
        // Paystack/Flutterwave are redirect flows (gateway_data carries
        // authorization_url/link), there is no Stripe-style secret.
        $fraud = \App\Features\Fraud\Models\FraudEvent::where('order_id', $order->id)
            ->latest('created_at')->first();
        $fraudScore = $fraud ? (int) round((float) $fraud->risk_score) : null;

        return array_merge([
            'order_id' => $order->id,
            'orderId' => $order->id,
            'payment_intent_id' => $order->payment_intent_id,
            'paymentIntentId' => $order->payment_intent_id,
            'fraud_risk_score' => $fraudScore,
            'fraudRiskScore' => $fraudScore,
            'requires_additional_verification' => $fraud !== null
                && in_array($fraud->status, ['pending', 'flagged', 'reviewed', 'escalated'], true),
            'requiresAdditionalVerification' => $fraud !== null
                && in_array($fraud->status, ['pending', 'flagged', 'reviewed', 'escalated'], true),
            'status' => $order->status,
            'total_amount' => $total,
            'currency' => $order->currency,
            'items' => $order->items->map(fn ($item) => [
                'ticket_tier_id' => $item->ticket_tier_id,
                'name' => $item->ticketTier->name ?? null,
                'quantity' => (int) $item->quantity,
                'unit_price' => (float) $item->unit_price,
                'line_total' => round((float) $item->unit_price * (int) $item->quantity, 2),
            ])->values(),
            'price_breakdown' => [
                'subtotal' => (float) ($order->subtotal ?? $total),
                'tax' => (float) ($order->tax_amount ?? 0),
                'discount' => (float) ($order->discount_amount ?? 0),
                'total' => $total,
                'currency' => $order->currency,
            ],
        ], $extra);
    }

    private function isUniqueViolation(QueryException $e): bool
    {
        $sqlState = (string) ($e->errorInfo[0] ?? '');

        return in_array($sqlState, ['23505', '23000'], true)
            || str_contains(strtolower($e->getMessage()), 'unique');
    }
}
