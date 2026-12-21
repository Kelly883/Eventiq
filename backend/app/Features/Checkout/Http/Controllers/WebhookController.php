<?php

namespace App\Features\Checkout\Http\Controllers;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Jobs\SendTicketDeliveryJob;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\QRCodeTicketing\Services\QRCodeService;
use App\Http\Controllers\Controller;
use App\Models\AnalyticsEventsMetric;
use App\Models\TicketTier;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

class WebhookController extends Controller
{
    public function __construct(
        private PaystackService $paystack,
        private FlutterwaveService $flutterwave,
        private QRCodeService $qrCodeService,
        private \App\Features\OrganizerProfile\Services\OrganizerNotificationService $organizerNotificationService,
        private \App\Services\WebhookAlertService $webhookAlerts,
    ) {
    }

    /**
     * POST /api/webhooks/payment-provider - unified entry point for both
     * gateways (detects which one via header presence, since Paystack
     * sends x-paystack-signature and Flutterwave sends verif-hash).
     *
     * Defense in depth: verifies the webhook signature first, THEN
     * independently calls the gateway's own verify-transaction API rather
     * than trusting amounts/status straight from the webhook body -
     * signature verification proves the request came from the gateway,
     * not that the payload wasn't stale or the transaction is really
     * complete on the gateway's own records.
     */
    public function handle(Request $request)
    {
        $gateway = $this->detectGateway($request);

        if (! $gateway) {
            Log::warning('WebhookController: could not determine gateway from headers', ['ip' => $request->ip()]);
            $this->webhookAlerts->alert('unrecognized_source', 'Webhook received without recognizable gateway signature headers', [
                'ip' => $request->ip(),
            ]);

            return response()->json(['message' => 'Unrecognized webhook source'], 400);
        }

        $reference = $this->verifyAndExtractReference($request, $gateway);

        if (! $reference) {
            $this->webhookAlerts->alert('signature_verification_failed', 'Webhook signature verification failed', [
                'gateway' => $gateway,
                'ip' => $request->ip(),
            ]);

            return response()->json(['message' => 'Invalid signature'], 401);
        }

        $order = Order::where('payment_intent_id', $reference)->first();

        if (! $order) {
            Log::warning("WebhookController: no order found for reference {$reference}");
            $this->webhookAlerts->notice('unknown_reference', 'Webhook for unknown reference', [
                'gateway' => $gateway,
                'reference' => $reference,
            ]);

            return response()->json(['received' => true]); // 200 so the gateway doesn't retry forever on a ref we'll never recognize
        }

        // The webhook's gateway must be the gateway the order was created
        // with; a signed event from the other gateway for the same
        // reference must never complete (or refund) this order.
        if ($order->payment_gateway && strtolower((string) $order->payment_gateway) !== $gateway) {
            $this->webhookAlerts->alert('gateway_mismatch', 'Webhook gateway does not match order gateway', [
                'gateway' => $gateway,
                'order_gateway' => $order->payment_gateway,
                'order_id' => $order->id,
                'reference' => $reference,
            ]);

            return response()->json(['message' => 'Gateway mismatch - payment not processed'], 422);
        }

        // Handle refund/chargeback events BEFORE the completed-order early
        // return: refunds and disputes arrive *after* the payment succeeded
        // (order already 'completed'), so they must not be swallowed by it.
        $eventType = $request->input('event', $request->input('type', ''));
        if ($this->isRefundEvent($eventType)) {
            $eventId = $this->extractEventId($request, $gateway);
            if ($eventId && $this->isEventAlreadyProcessed($eventId)) {
                Log::info("WebhookController: duplicate refund event {$eventId} for order {$order->id}, skipping");
                $this->webhookAlerts->notice('duplicate_event', 'Duplicate webhook event skipped', [
                    'gateway' => $gateway,
                    'event_id' => $eventId,
                    'order_id' => $order->id,
                ]);
                return response()->json(['received' => true]);
            }

            return $this->handleRefundEvent($order, $request, $gateway, $eventType);
        }

        if ($order->status === 'completed') {
            // Already processed - webhook delivery isn't guaranteed
            // exactly-once. Heal a completed order missing tickets.
            app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->healIfNeeded($order);

            return response()->json(['received' => true]);
        }

        if (in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
            // A success event must never resurrect a refunded/charged-back
            // order (tickets already void, reservations released).
            return response()->json(['received' => true]);
        }

        // Event ID deduplication. The extracted id is the gateway
        // TRANSACTION id (data.id), shared by the pending and success
        // events for one payment — deduping on it unconditionally
        // strands a payment that was first seen pending (or whose
        // late auto-refund is awaiting redelivery). Only skip when
        // the money state is already terminal, or this is a duplicate
        // non-success event for a terminal non-paid order. Completion
        // itself is transactional/idempotent.
        $eventId = $this->extractEventId($request, $gateway);
        $isSuccessEvent = in_array(strtolower((string) $eventType), ['charge.success', 'charge.completed'], true);
        $paymentStatus = Payment::where('order_id', $order->id)->value('status');
        $paymentStatus = $paymentStatus instanceof \BackedEnum ? $paymentStatus->value : (string) $paymentStatus;
        $alreadyTerminal = (in_array($paymentStatus, ['success', 'refunded', 'partially_refunded', 'charged_back'], true)
                && $order->status === 'completed')
            || (! $isSuccessEvent && in_array($order->status, ['failed', 'abandoned', 'expired', 'cancelled'], true));
        if ($eventId && $alreadyTerminal && $this->isEventAlreadyProcessed($eventId)) {
            Log::info("WebhookController: duplicate event {$eventId} for order {$order->id}, skipping");
            $this->webhookAlerts->notice('duplicate_event', 'Duplicate webhook event skipped', [
                'gateway' => $gateway,
                'event_id' => $eventId,
                'order_id' => $order->id,
            ]);
            return response()->json(['received' => true]);
        }

        if ($gateway === 'flutterwave' && empty($request->input('data.id'))) {
            Log::warning("WebhookController: flutterwave payload missing data.id for reference {$reference}");
            $this->webhookAlerts->alert('invalid_payload', 'Flutterwave webhook payload missing data.id', [
                'gateway' => $gateway,
                'reference' => $reference,
                'order_id' => $order->id,
            ]);

            return response()->json(['message' => 'Invalid flutterwave payload'], 422);
        }

        try {
            $flutterwaveTransactionId = $gateway === 'flutterwave' ? (string) ($request->input('data.id') ?? '') : '';
            $verification = $gateway === 'paystack'
                ? $this->paystack->verifyTransaction($reference)
                : $this->flutterwave->verifyTransaction($flutterwaveTransactionId);
            $verification = is_array($verification) ? $verification : [];
        } catch (\Throwable $e) {
            Log::error("WebhookController: gateway verification call failed for {$reference}: " . $e->getMessage());
            $this->webhookAlerts->alert('verification_api_error', 'Gateway verify-transaction call threw an exception', [
                'gateway' => $gateway,
                'reference' => $reference,
                'order_id' => $order->id,
                'error' => $e->getMessage(),
            ]);

            return response()->json(['message' => 'Verification failed'], 502);
        }

        // Unknown/intermediate gateway statuses stay pending, never failed.
        $status = \App\Features\Checkout\Services\GatewayVerification::status($gateway, $verification);

        // Late payment: the order reached a terminal non-paid state
        // (expired/failed/abandoned/cancelled) and its inventory +
        // pricing-window reservations were released before the money
        // arrived. A later success must re-reserve both, or be refunded.
        $isLatePayment = in_array($order->status, ['expired', 'failed', 'abandoned', 'cancelled'], true);

        if ($status === 'success') {
            // Exact money match: gateway, reference/tx_ref, amount to the
            // minor unit, currency. No tolerance for underpayment, and a
            // success missing any of these fails closed.
            $mismatch = \App\Features\Checkout\Services\GatewayVerification::mismatchReason(
                $gateway,
                $verification,
                $reference,
                (float) $order->total_amount,
                (string) ($order->currency ?? 'NGN'),
                $order->payment_gateway,
            );

            if ($mismatch !== null) {
                Log::error("WebhookController: {$mismatch} for order {$order->id}");
                $this->webhookAlerts->alert($mismatch, 'Gateway verification does not exactly match the order', [
                    'gateway' => $gateway,
                    'order_id' => $order->id,
                    'reference' => $reference,
                    'expected_amount' => (float) $order->total_amount,
                    'gateway_amount' => \App\Features\Checkout\Services\GatewayVerification::amountMajor($gateway, $verification),
                    'expected_currency' => strtoupper((string) ($order->currency ?? 'NGN')),
                    'gateway_currency' => \App\Features\Checkout\Services\GatewayVerification::currency($verification),
                ]);

                if ($isLatePayment) {
                    // Money arrived for an order we will not fulfil at
                    // that amount/reference - refund what actually
                    // arrived, in full.
                    $refunded = $this->handleLateExpiredPayment(
                        $order, $gateway, $reference, $verification,
                        \App\Features\Checkout\Services\GatewayVerification::amountMajor($gateway, $verification),
                        "Verification {$mismatch} on late payment", $eventId
                    );

                    return $refunded
                        ? response()->json(['received' => true, 'refunded' => true])
                        : response()->json(['message' => 'Late-payment refund pending - retry'], 502);
                }

                return response()->json(['message' => 'Payment verification mismatch - not processed'], 422);
            }

            if ($isLatePayment && ! $this->hasInventoryForOrder($order)) {
                // Tickets are gone - refund without entering fulfilment.
                // (Re-checked atomically under lock below.)
                $refunded = $this->handleLateExpiredPayment($order, $gateway, $reference, $verification, null, 'Tickets sold out after order expired', $eventId);

                return $refunded
                    ? response()->json(['received' => true, 'refunded' => true])
                    : response()->json(['message' => 'Late-payment refund pending - retry'], 502);
            }
        }

        if ($status === 'pending') {
            // Still settling at the gateway: keep the order as-is (a late
            // order stays expired until money actually lands), record the
            // pending payment state, send nothing.
            // Never clobber a refund intent / terminal money state.
            Payment::where('order_id', $order->id)
                ->whereNotIn('status', ['success', 'refunded', 'partially_refunded', 'charged_back', 'refund_pending'])
                ->update([
                    'gateway_response' => $verification,
                    'webhook_event_id' => $eventId,
                ]);

            return response()->json(['received' => true]);
        }

        if ($status !== 'success') {
            // failed / abandoned: only a pending order transitions (the
            // observer releases its reservations exactly once).
            DB::transaction(function () use ($order, $status, $verification, $eventId) {
                $locked = Order::whereKey($order->id)->lockForUpdate()->first();
                if ($locked && $locked->status === 'pending') {
                    $locked->update(['status' => $status === 'abandoned' ? 'abandoned' : 'failed']);
                }
                Payment::where('order_id', $order->id)
                    ->whereNotIn('status', ['success', 'refunded', 'partially_refunded', 'charged_back', 'refund_pending'])
                    ->update([
                        'status' => $status,
                        'gateway_response' => $verification,
                        'webhook_event_id' => $eventId,
                    ]);
            });

            return response()->json(['received' => true]);
        }

        try {
            DB::transaction(function () use ($order, $verification, $isLatePayment, $eventId, $gateway) {
                // Lock and re-check: a concurrent refund/chargeback/
                // completion must win over this success event.
                $locked = Order::whereKey($order->id)->lockForUpdate()->first() ?? $order;
                if (in_array($locked->status, ['completed', 'refunded', 'chargeback', 'partially_refunded'], true)) {
                    return;
                }

                if ($isLatePayment) {
                    // A late auto-refund already in flight must win over
                    // fulfilment, or the customer gets tickets AND money.
                    if (\Illuminate\Support\Facades\Schema::hasColumn('payments', 'refund_reference')
                        && Payment::where('order_id', $locked->id)
                            ->where('status', 'refund_pending')
                            ->where('refund_reference', \App\Services\PaymentGatewayService::latePaymentReference((string) $locked->id))
                            ->exists()) {
                        throw new \RuntimeException('late_refund_in_flight');
                    }
                    $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
                    $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
                    if (! $inventory->reReserveOrder($locked) || ! $pricing->reReserveOrder($locked)) {
                        throw new \RuntimeException('inventory_no_longer_available');
                    }
                }

                $locked->update(['status' => 'completed']);
                $paymentAttrs = [
                    'status' => 'success',
                    'gateway_response' => $verification,
                    'gateway_transaction_id' => \App\Features\Checkout\Services\GatewayVerification::transactionId($verification),
                    'webhook_event_id' => $eventId,
                ];
                if (\Illuminate\Support\Facades\Schema::hasColumn('payments', 'paid_at')) {
                    $paymentAttrs['paid_at'] = now();
                }
                Payment::where('order_id', $locked->id)->update($paymentAttrs);

                app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->fulfil($locked);
                $order->forceFill(['status' => 'completed']);
            });
        } catch (\RuntimeException $e) {
            if (in_array($e->getMessage(), ['inventory_no_longer_available', 'late_refund_in_flight'], true) && $isLatePayment) {
                // Sold out between the fast-path check and the locked
                // re-reserve (or a late refund is already in flight):
                // roll everything back and refund / reconcile it.
                $refunded = $this->handleLateExpiredPayment($order, $gateway, $reference, $verification, null, 'Tickets sold out (raced between availability check and fulfilment)', $eventId);

                return $refunded
                    ? response()->json(['received' => true, 'refunded' => true])
                    : response()->json(['message' => 'Late-payment refund pending - retry'], 502);
            }

            throw $e;
        }

        if ($order->fresh()->status !== 'completed') {
            // A concurrent terminal transition won; do not notify/email.
            return response()->json(['received' => true]);
        }

        if ($order->save_payment_method && $order->user) {
            app(\App\Features\Payment\Services\PaymentMethodCaptureService::class)
                ->capture($order->user, $gateway, $verification, $order->id);
        }

        $this->organizerNotificationService->notifyPaymentSuccess($order);

        // Ticket email respects email_ticket_updates; per-ticket
        // DeliveryEvents recorded at fulfilment are marked by the job.
        app(\App\Features\Delivery\Services\TicketResendService::class)
            ->dispatchPurchaseEmail($order);

        return response()->json(['received' => true]);
    }

    /**
     * Check (optionally under row locks) whether every order item can still
     * be fulfilled, i.e. the tier has at least the requested quantity left.
     */
    private function hasInventoryForOrder(Order $order, bool $lockRows = false): bool
    {
        // Released tier-inventory and pricing-window reservations must
        // both fit again before a late payment may be fulfilled.
        return app(\App\Features\Checkout\Services\TierInventoryReservationService::class)
                ->canReReserveOrder($order)
            && app(\App\Features\Pricing\Services\EffectivePricingService::class)
                ->canReReserveOrder($order, $lockRows);
    }

    /**
     * Money arrived after the order had already been expired (and its
     * inventory possibly re-sold). Refund the customer in full via the
     * exactly-once gateway refund protocol (intent persisted before
     * the call, deterministic reference, reconcile on retry — see
     * PaymentGatewayService). Returns true only when the refund is
     * confirmed and recorded; on failure the order stays in its
     * terminal non-paid state and the payment stays refund_pending
     * with the intent marker intact, so webhook redelivery reconciles
     * instead of double-refunding or silently keeping the money.
     */
    private function handleLateExpiredPayment(
        Order $order,
        string $gateway,
        string $reference,
        array $verification,
        ?float $verifiedAmount,
        string $reason,
        ?string $eventId = null
    ): bool {
        $payment = Payment::where('order_id', $order->id)->orderByDesc('created_at')->first();

        $refundAmount = $verifiedAmount ?? (float) ($payment?->amount ?? $order->total_amount);

        $gatewayTransactionId = (string) (\App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
            ?? $payment?->gateway_transaction_id
            ?? ($gateway === 'paystack' ? $reference : ''));
        $refundReason = 'Order expired before payment completed - automatic full refund';

        try {
            app(\App\Services\PaymentGatewayService::class)->refundLatePayment(
                $order, $payment, $gateway, $gatewayTransactionId,
                $refundAmount, $refundReason, $verification, $eventId
            );
        } catch (\Throwable $e) {
            Log::error("WebhookController: automatic refund failed for expired order {$order->id}: " . $e->getMessage());
            $this->webhookAlerts->alert('late_payment_refund_failed', 'Automatic refund for expired order failed - will reconcile on redelivery', [
                'gateway' => $gateway,
                'order_id' => $order->id,
                'reference' => $reference,
                'error' => $e->getMessage(),
            ]);

            return false;
        }

        $this->webhookAlerts->alert('late_payment_refunded', 'Payment received for expired order - refunded', [
            'gateway' => $gateway,
            'order_id' => $order->id,
            'reference' => $reference,
            'reason' => $reason,
            'verified_amount' => $verifiedAmount,
        ]);

        return true;
    }

    private function detectGateway(Request $request): ?string
    {
        if ($request->hasHeader('x-paystack-signature')) return 'paystack';
        if ($request->hasHeader('verif-hash')) return 'flutterwave';

        return null;
    }

    private function verifyAndExtractReference(Request $request, string $gateway): ?string
    {
        if ($gateway === 'paystack') {
            $valid = $this->paystack->verifyWebhookSignature(
                $request->getContent(),
                $request->header('x-paystack-signature', '')
            );

            return $valid ? ($request->input('data.reference')) : null;
        }

        $valid = $this->flutterwave->verifyWebhookSignature($request->header('verif-hash', ''));

        return $valid ? ($request->input('data.tx_ref') ?? $request->input('txRef')) : null;
    }

    private function extractEventId(Request $request, string $gateway): ?string
    {
        if ($gateway === 'paystack') {
            return $request->input('data.id')
                ?? $request->input('data.event.id')
                ?? $request->header('x-paystack-event-id')
                ?? null;
        }

        if ($gateway === 'flutterwave') {
            return $request->input('data.id')
                ?? $request->header('verif-hash')
                ?? null;
        }

        return null;
    }

    private function isEventAlreadyProcessed(?string $eventId): bool
    {
        if (!$eventId) {
            return false;
        }

        return Payment::where('webhook_event_id', $eventId)->exists();
    }

    private function isRefundEvent(string $eventType): bool
    {
        $refundEvents = [
            'charge.dispute',
            'charge.refund',
            'chargeback',
            'refund.process',
            'transaction.refund',
        ];

        return in_array(strtolower($eventType), array_map('strtolower', $refundEvents), true);
    }

    private function handleRefundEvent(Order $order, Request $request, string $gateway, string $eventType): \Illuminate\Http\JsonResponse
    {
        $isChargeback = str_contains(strtolower($eventType), 'dispute') || str_contains(strtolower($eventType), 'chargeback');
        
        DB::transaction(function () use ($order, $request, $gateway, $eventType, $isChargeback) {
            // Re-fetch under lock and USE the fresh copy: the status guard
            // below must read post-lock state, not the possibly-stale model
            // passed in (otherwise two concurrent refund events can both
            // pass the guard and double-apply).
            $order = Order::whereKey($order->id)->lockForUpdate()->first() ?? $order;

            if (in_array($order->status, ['refunded', 'chargeback'], true)) {
                return;
            }

            $payment = $order->payments()->whereIn('status', ['success', 'partially_refunded'])->first();
            if (!$payment) {
                return;
            }

            $gatewayTransactionId = $request->input('data.transaction_id') 
                ?? $request->input('data.id')
                ?? null;

            $refundAmount = (float) ($request->input('data.amount') ?? $request->input('data.refund_amount') ?? 0);
            
            if ($gateway === 'paystack') {
                $refundAmount = $refundAmount / 100;
            }

            // Refund amount verification: guard against over-refunds
            // (defense in depth on top of the gateway's own checks).
            $paidAmount = (float) $payment->amount;

            if ($refundAmount > 0 && (int) round($refundAmount * 100) > (int) round($paidAmount * 100)) {
                $this->webhookAlerts->alert('refund_amount_exceeds_payment', 'Refund event amount exceeds original payment', [
                    'gateway' => $gateway,
                    'order_id' => $order->id,
                    'event_type' => $eventType,
                    'paid_amount' => $paidAmount,
                    'refund_amount' => $refundAmount,
                ]);
                // Clamp to what was actually paid.
                $refundAmount = $paidAmount;
            }

            if ($eventId = $this->extractEventId($request, $gateway)) {
                $payment->update(['webhook_event_id' => $eventId]);
            }

            if ($isChargeback) {
                $order->update([
                    'status' => 'chargeback',
                    'failure_reason' => "Chargeback received: {$eventType}",
                ]);
                
                $payment->update([
                    'status' => 'charged_back',
                    'gateway_transaction_id' => $gatewayTransactionId,
                    'gateway_response' => $request->all(),
                    'last_error' => "Chargeback: {$eventType}",
                ]);
                
                if ($order->tickets()->where('status', 'valid')->count() > 0) {
                    $order->tickets()->where('status', 'valid')->update([
                        'status' => 'void',
                        'refund_status' => 'charged_back',
                    ]);
                    Cache::forget('dashboard-overview:' . $order->user_id);
                }
                
                $this->webhookAlerts->alert('chargeback_received', 'Chargeback/dispute event received, tickets voided', [
                    'gateway' => $gateway,
                    'order_id' => $order->id,
                    'event_type' => $eventType,
                ]);
                
                Log::warning("WebhookController: order {$order->id} chargeback received, tickets voided");
            } elseif ($refundAmount <= 0 || (int) round($refundAmount * 100) >= (int) round($paidAmount * 100)) {
                $order->update([
                    'status' => 'refunded',
                    'failure_reason' => "Full refund processed: {$eventType}",
                ]);
                
                $payment->update([
                    'status' => 'refunded',
                    'refunded_amount' => $refundAmount,
                    'is_fully_refunded' => true,
                    'refunded_at' => now(),
                    'refund_reason' => $request->input('data.reason', $eventType),
                    'gateway_transaction_id' => $gatewayTransactionId,
                    'gateway_response' => $request->all(),
                ]);
                
                if ($order->tickets()->where('status', 'valid')->count() > 0) {
                    $order->tickets()->where('status', 'valid')->update([
                        'status' => 'void',
                        'refund_status' => 'fully_refunded',
                    ]);
                    Cache::forget('dashboard-overview:' . $order->user_id);
                }
                
                Log::info("WebhookController: order {$order->id} fully refunded, tickets voided");
            } else {
                // Partial refund: never let cumulative refunds exceed the paid amount.
                $newRefundedTotal = min(
                    (float) ($payment->refunded_amount ?? 0) + $refundAmount,
                    $paidAmount
                );

                $order->update([
                    'status' => 'partially_refunded',
                    'failure_reason' => "Partial refund: {$eventType}",
                ]);
                
                $payment->update([
                    'status' => 'partially_refunded',
                    'refunded_amount' => $newRefundedTotal,
                    'is_fully_refunded' => (int) round($newRefundedTotal * 100) >= (int) round($paidAmount * 100),
                    'refunded_at' => now(),
                    'refund_reason' => $request->input('data.reason', $eventType),
                    'gateway_transaction_id' => $gatewayTransactionId,
                    'gateway_response' => $request->all(),
                ]);
                
                Log::info("WebhookController: order {$order->id} partially refunded ({$refundAmount})");
            }
        });

        return response()->json(['received' => true]);
    }
}
