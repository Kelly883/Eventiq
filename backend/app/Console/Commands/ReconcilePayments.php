<?php

namespace App\Console\Commands;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Models\AuditLog;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Payment Reconciliation Command.
 *
 * Compares EventIQ local payment/order state against Paystack and Flutterwave
 * authoritative APIs. Safe to run repeatedly. Never issues tickets twice.
 */
class ReconcilePayments extends Command
{
    protected $signature = 'payments:reconcile
                            {--hours= : Look back this many hours (default: config payment.reconcile.lookback_hours)}
                            {--gateway= : Specific gateway (paystack|flutterwave), default both}
                            {--dry-run : Report only, make no changes}';

    protected $description = 'Reconcile local payment/order state with payment gateways';

    private array $results = [
        'checked' => 0,
        'matched' => 0,
        'discrepancies' => 0,
        'refunded' => 0,
        'failed' => 0,
        'skipped' => 0,
    ];

    public function handle(
        PaystackService $paystack,
        FlutterwaveService $flutterwave,
    ): int {
        $hours = $this->option('hours') !== null && $this->option('hours') !== ''
            ? (int) $this->option('hours')
            : (int) config('payment.reconcile.lookback_hours', 720);
        if ($hours < 1) {
            $hours = (int) config('payment.reconcile.lookback_hours', 720);
        }
        $gateway = $this->option('gateway');
        $dryRun = $this->option('dry-run');

        $this->info("Starting payment reconciliation (last {$hours} hours, dry-run: " . ($dryRun ? 'yes' : 'no') . ")");

        $cutoff = now()->subHours($hours);

        // Pending/ambiguous payments, plus successful payments whose
        // order completed without tickets (fulfilment crashed/never ran)
        // so reconciliation heals them instead of skipping forever.
        $query = Payment::where('created_at', '>=', $cutoff)
            ->where(function ($q) {
                $q->whereIn('status', ['pending', 'processing', 'initiated', 'refund_pending'])
                    ->orWhere(function ($q2) {
                        $q2->where('status', 'success')
                            ->whereHas('order', fn ($o) => $o
                                ->where('status', 'completed')
                                ->whereDoesntHave('tickets'));
                    });
            });

        if ($gateway) {
            $query->where('gateway', $gateway);
        }

        $payments = $query->get();

        $this->info("Found {$payments->count()} payments to reconcile");

        foreach ($payments as $payment) {
            $this->results['checked']++;
            $this->reconcilePayment($payment, $paystack, $flutterwave, $dryRun);
        }

        // Summary
        $this->newLine();
        $this->info("Reconciliation complete:");
        $this->table(
            ['Metric', 'Count'],
            [
                ['Checked', $this->results['checked']],
                ['Matched', $this->results['matched']],
                ['Discrepancies', $this->results['discrepancies']],
                ['Refunded', $this->results['refunded']],
                ['Failed', $this->results['failed']],
                ['Skipped', $this->results['skipped']],
            ]
        );

        // Alert on discrepancies
        if ($this->results['discrepancies'] > 0) {
            Log::warning('Payment reconciliation found discrepancies', [
                'count' => $this->results['discrepancies'],
                'hours' => $hours,
            ]);
        }

        return $this->results['discrepancies'] > 0 ? Command::FAILURE : Command::SUCCESS;
    }

    private function reconcilePayment(
        Payment $payment,
        PaystackService $paystack,
        FlutterwaveService $flutterwave,
        bool $dryRun,
    ): void {
        // Payment::gateway is enum-cast; normalize before string matches
        // (matching the enum against strings silently reconciled nothing).
        $gateway = $payment->gateway?->value ?? (string) $payment->gateway;
        $reference = $payment->payment_intent_id ?? $payment->gateway_reference;

        if (!$reference) {
            $this->warn("Payment {$payment->id}: no reference, skipping");
            $this->results['skipped']++;
            return;
        }

        try {
            // verify*() return the unwrapped `data` object. Flutterwave
            // must be verified by tx_ref here: saved-method charges know
            // only our reference until the gateway assigns an id.
            $data = match ($gateway) {
                'paystack' => $paystack->verifyTransaction($reference),
                'flutterwave' => $payment->gateway_transaction_id
                    ? $flutterwave->verifyTransaction((string) $payment->gateway_transaction_id)
                    : $flutterwave->verifyByReference($reference),
                default => throw new \RuntimeException("Unknown gateway: {$gateway}"),
            };
            $verification = ['data' => is_array($data) ? $data : []];
        } catch (\Throwable $e) {
            $this->error("Payment {$payment->id}: gateway verification failed - {$e->getMessage()}");
            $this->results['skipped']++;
            return;
        }

        $rawStatus = (string) data_get($verification, 'data.status', '');
        $status = \App\Features\Checkout\Services\GatewayVerification::status($gateway, $verification);
        if ($status === 'pending' && ! in_array(strtolower($rawStatus), ['pending', 'processing', 'ongoing'], true)) {
            $status = 'unknown';
        }

        // Exact money match before any success is applied locally:
        // reference/tx_ref, amount to the minor unit, currency, gateway.
        if ($status === 'success') {
            $mismatch = \App\Features\Checkout\Services\GatewayVerification::mismatchReason(
                $gateway, $verification, (string) $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), $gateway,
            );
            if ($mismatch !== null) {
                $this->error("Payment {$payment->id}: verification {$mismatch} - not completing");
                $this->results['discrepancies']++;
                if (! $dryRun) {
                    $this->logDiscrepancy($payment, $mismatch, $verification, false);
                    $order = Order::find($payment->order_id);
                    if ($order && $this->stillLatePayment($order)) {
                        $this->refundLatePayment($payment, $order, $gateway, $verification,
                            \App\Features\Checkout\Services\GatewayVerification::amountMajor($gateway, $verification));
                    }
                }
                return;
            }
        }

        // Handle based on status
        match ($status) {
            'success' => $this->handleGatewaySuccess($payment, $verification, $dryRun),
            'failed' => $this->handleGatewayFailure($payment, $verification, $dryRun),
            'abandoned' => $this->handleGatewayAbandoned($payment, $verification, $dryRun),
            'pending' => $this->info("Payment {$payment->id}: still pending at gateway"),
            'unknown' => $this->warn("Payment {$payment->id}: unknown gateway status '{$rawStatus}'"),
        };
    }

    private function handleGatewaySuccess(Payment $payment, array $verification, bool $dryRun): void
    {
        // An in-flight refund must win over fulfilment: the gateway
        // transaction verifies as success precisely because the
        // refund has not settled yet. Completing/healing here would
        // hand out tickets AND the money back. The refund path
        // (webhook / refunds:reconcile / intent retry) owns it.
        if (($payment->status?->value ?? (string) $payment->status) === 'refund_pending') {
            $this->warn("Payment {$payment->id}: gateway SUCCESS but refund in flight - not fulfilling");
            $this->results['discrepancies']++;
            if (! $dryRun) {
                $this->logDiscrepancy($payment, 'success_with_refund_pending', $verification, false);
            }
            return;
        }

        $order = Order::find($payment->order_id);

        if (! $order) {
            $this->error("Payment {$payment->id}: order {$payment->order_id} not found");
            $this->results['discrepancies']++;
            return;
        }

        // Never resurrect a refunded/charged-back order.
        if (in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
            $this->error("Payment {$payment->id}: gateway SUCCESS but order {$order->id} is {$order->status} - not resurrecting");
            $this->results['discrepancies']++;
            if (! $dryRun) {
                $this->logDiscrepancy($payment, 'success_for_terminal_order', $verification, false);
            }
            return;
        }

        $fulfilment = app(\App\Features\Checkout\Services\OrderFulfilmentService::class);

        // Already completed: heal missing tickets, otherwise matched.
        if ($order->status === 'completed') {
            $this->results['matched']++;
            if (! $dryRun && $fulfilment->needsFulfilment($order)) {
                $fulfilment->fulfil($order);
                $this->captureSavedMethod($payment, $order, $verification);
                $this->logDiscrepancy($payment, 'completed_without_tickets_healed', $verification, false);
            }
            return;
        }

        // Audit #102/#104: event cancelled/deleted/unpublished
        // while payment was in flight -- auto-refund, never
        // complete/fulfil. (Completed orders healed above;
        // cancellation refunds own those tickets.)
        if (! \App\Features\Payment\Support\EventCompletionGate::eventIsSaleable($order->event_id)) {
            $this->error("Payment {$payment->id}: gateway SUCCESS but event {$order->event_id} is no longer saleable - auto-refunding");
            $this->results['discrepancies']++;
            if (! $dryRun) {
                $this->logDiscrepancy($payment, 'success_for_unavailable_event', $verification, false);
                $gateway = $payment->gateway?->value ?? (string) $payment->gateway;
                $this->refundLatePayment($payment, $order, $gateway, $verification, null);
            }
            return;
        }

        $this->info("Payment {$payment->id}: gateway SUCCESS, completing order {$order->id}");
        $this->results['matched']++;

        // A released reservation (expired/failed order) must fit again
        // before completing, or inventory/pricing-window quantity oversells.
        // Re-read: the copy loaded before gateway verification is stale.
        $order = $order->fresh() ?? $order;
        if (in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
            $this->results['discrepancies']++;
            return;
        }
        $isLate = in_array($order->status, ['expired', 'failed', 'abandoned', 'cancelled'], true);
        $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
        $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
        if ($isLate && (! $inventory->canReReserveOrder($order) || ! $pricing->canReReserveOrder($order))) {
            $this->error("Payment {$payment->id}: inventory exhausted for late order {$order->id} - auto-refunding");
            $this->results['discrepancies']++;
            if (! $dryRun) {
                $this->logDiscrepancy($payment, 'inventory_exhausted_late_payment', $verification, false);
                // Only refund if still late under lock: a concurrent
                // completion must win over the auto-refund.
                if ($this->stillLatePayment($order)) {
                    $gateway = $payment->gateway?->value ?? (string) $payment->gateway;
                    $this->refundLatePayment($payment, $order, $gateway, $verification, null);
                }
            }
            return;
        }

        if (! $dryRun) {
            try {
                $completed = DB::transaction(function () use ($payment, $order, $verification, $pricing, $inventory, $fulfilment) {
                    $locked = Order::whereKey($order->id)->lockForUpdate()->first() ?? $order;
                    if (in_array($locked->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
                        return false;
                    }
                    $lockedPayment = Payment::whereKey($payment->id)->lockForUpdate()->first();
                    if ($lockedPayment
                        && ($lockedPayment->status?->value ?? (string) $lockedPayment->status) === 'refund_pending') {
                        return false;
                    }
                    // Derive late-ness from the LOCKED row: an order
                    // that expired after our read has released
                    // reservations to re-reserve; one revived
                    // meanwhile must not be re-reserved twice.
                    $isLate = in_array($locked->status, ['expired', 'failed', 'abandoned', 'cancelled'], true);
                    if ($isLate && (! $inventory->reReserveOrder($locked) || ! $pricing->reReserveOrder($locked))) {
                        // Roll back any partial re-reservation.
                        throw new \RuntimeException('inventory_no_longer_available');
                    }
                    if ($locked->status !== 'completed') {
                        $locked->update(['status' => 'completed']);
                    }
                    // Fulfil before marking the money success (same
                    // transaction: a fulfilment failure rolls both back).
                    $fulfilment->fulfil($locked->fresh());
                    $payment->update([
                        'status' => 'success',
                        'action_type' => null,
                        'paid_at' => $payment->paid_at ?? now(),
                        'gateway_transaction_id' => \App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
                            ?? $payment->gateway_transaction_id,
                    ]);

                    return true;
                });
            } catch (\RuntimeException $e) {
                if ($e->getMessage() !== 'inventory_no_longer_available') {
                    throw $e;
                }
                $completed = false;
            }

            if (! $completed) {
                $this->results['discrepancies']++;
                $this->logDiscrepancy($payment, 'inventory_exhausted_late_payment', $verification, false);
                $freshOrder = $order->fresh();
                if ($freshOrder && in_array($freshOrder->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)
                    && ($payment->fresh()?->status?->value ?? '') !== 'refund_pending') {
                    $gateway = $payment->gateway?->value ?? (string) $payment->gateway;
                    $this->refundLatePayment($payment, $freshOrder, $gateway, $verification, null);
                }
                return;
            }

            $this->captureSavedMethod($payment, $order->fresh(), $verification);
            $this->logDiscrepancy($payment, 'missed_webhook_success_recovered', $verification, false);
        }
    }

    /** True only if the order is STILL terminal non-paid under its row lock. */
    private function stillLatePayment(Order $order): bool
    {
        return DB::transaction(function () use ($order) {
            $locked = Order::whereKey($order->id)->lockForUpdate()->first();

            return $locked !== null
                && in_array($locked->status, ['expired', 'failed', 'abandoned', 'cancelled'], true);
        });
    }

    /**
     * Exactly-once late-payment auto-refund (intent persisted before
     * the gateway call, deterministic reference, reconcile on retry).
     * Failure leaves refund_pending for the next reconciliation run.
     */
    private function refundLatePayment(Payment $payment, Order $order, string $gateway, array $verification, ?float $verifiedAmount): void
    {
        try {
            app(\App\Services\PaymentGatewayService::class)->refundLatePayment(
                $order,
                $payment->fresh() ?? $payment,
                $gateway,
                (string) (\App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
                    ?? $payment->gateway_transaction_id
                    ?? ($gateway === 'paystack' ? ($payment->payment_intent_id ?? '') : '')),
                $verifiedAmount ?? (float) $payment->amount,
                'Order expired before payment completed - automatic full refund',
                \App\Features\Checkout\Services\GatewayVerification::data($verification),
            );
            $this->results['refunded']++;
            $this->info("Payment {$payment->id}: late payment auto-refunded for order {$order->id}");
        } catch (\Throwable $e) {
            $this->error("Payment {$payment->id}: late-payment auto-refund failed ({$e->getMessage()}) - refund_pending, will reconcile next run");
            Log::error('ReconcilePayments late-payment refund failed', [
                'payment_id' => $payment->id,
                'order_id' => $order->id,
                'error' => $e->getMessage(),
            ]);
        }
    }

    private function captureSavedMethod(Payment $payment, Order $order, array $verification): void
    {
        if ($order->save_payment_method && $order->user) {
            // Payment::gateway is enum-cast; pass its string value.
            $gateway = $payment->gateway?->value ?? (string) $payment->gateway;
            app(\App\Features\Payment\Services\PaymentMethodCaptureService::class)
                ->capture($order->user, $gateway, $verification, $order->id);
        }
    }

    private function handleGatewayFailure(Payment $payment, array $verification, bool $dryRun): void
    {
        $order = Order::find($payment->order_id);

        if (!$order || in_array($order->status, ['completed', 'refunded', 'chargeback', 'partially_refunded'], true)) {
            $this->info("Payment {$payment->id}: gateway FAILED but order already {$order?->status} — ignoring");
            $this->results['matched']++;
            return;
        }

        $this->info("Payment {$payment->id}: gateway confirms FAILED");

        if (!$dryRun) {
            $payment->update([
                'status' => 'failed',
                'action_type' => null,
                'last_error' => 'Gateway confirms payment failed',
            ]);

            if ($order->status === 'pending'
                && ! Payment::where('order_id', $order->id)->where('status', 'success')->exists()) {
                $order->update(['status' => 'failed']);
            }
        }

        $this->results['failed']++;
    }

    private function handleGatewayAbandoned(Payment $payment, array $verification, bool $dryRun): void
    {
        $order = Order::find($payment->order_id);

        if (!$order || in_array($order->status, ['completed', 'refunded', 'chargeback', 'partially_refunded'], true)) {
            $this->results['matched']++;
            return;
        }

        $this->info("Payment {$payment->id}: gateway confirms ABANDONED");

        if (!$dryRun) {
            $payment->update([
                'status' => 'abandoned',
                'action_type' => null,
            ]);

            if ($order->status === 'pending') {
                $order->update(['status' => 'abandoned']);
            }
        }

        $this->results['failed']++;
    }

    private function logDiscrepancy(Payment $payment, string $type, array $gatewayData, bool $dryRun): void
    {
        // Verification payloads can carry chargeable secrets
        // (authorization_code / card token); never persist them.
        $gatewayData = \App\Features\Payment\Support\GatewayResponseRedactor::redact($gatewayData);
        AuditLog::create([
            'action' => "payment_reconciliation_discrepancy",
            'target_type' => Payment::class,
            'target_id' => $payment->id,
            'user_id' => null,
            'context' => [
                'type' => $type,
                'payment_id' => $payment->id,
                'order_id' => $payment->order_id,
                'local_status' => $payment->status?->value ?? (string) $payment->status,
                'gateway' => $payment->gateway?->value ?? (string) $payment->gateway,
                'dry_run' => $dryRun,
                'gateway_data' => $gatewayData,
            ],
            'ip_address' => '0.0.0.0',
        ]);
    }
}
