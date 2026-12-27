<?php

namespace App\Console\Commands;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Models\RefundRequest;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Models\AuditLog;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

/**
 * Refund Reconciliation Command.
 *
 * Detects situations where the gateway has refunded a payment but EventIQ
 * still shows the order as completed or tickets as valid.
 */
class ReconcileRefunds extends Command
{
    protected $signature = 'refunds:reconcile
                            {--hours= : Look back this many hours (default: config payment.reconcile.refund_lookback_hours)}
                            {--gateway= : Specific gateway (paystack|flutterwave), default both}
                            {--dry-run : Report only, make no changes}';

    protected $description = 'Reconcile local refund state with payment gateways';

    private array $results = [
        'checked' => 0,
        'matched' => 0,
        'discrepancies' => 0,
        'tickets_voided' => 0,
        'skipped' => 0,
    ];

    public function handle(
        PaystackService $paystack,
        FlutterwaveService $flutterwave,
    ): int {
        $hours = $this->option('hours') !== null && $this->option('hours') !== ''
            ? (int) $this->option('hours')
            : (int) config('payment.reconcile.refund_lookback_hours', 2160);
        if ($hours < 1) {
            $hours = (int) config('payment.reconcile.refund_lookback_hours', 2160);
        }
        $gateway = $this->option('gateway');
        $dryRun = $this->option('dry-run');

        $this->info("Starting refund reconciliation (last {$hours} hours, dry-run: " . ($dryRun ? 'yes' : 'no') . ")");

        $cutoff = now()->subHours($hours);

        // Payments that may have been refunded at the gateway.
        // Refund-relevant window, NOT just created_at: a refund or
        // chargeback lands days-to-weeks after purchase, so keying
        // solely on a short created_at window (the old scheduled
        // --hours=12) structurally missed them. A payment is in
        // scope when it was paid/created inside the (long) lookback,
        // was touched inside it, or carries an in-flight/partial
        // refund state regardless of age.
        $query = Payment::where(function ($q) use ($cutoff) {
            $q->where(function ($q2) use ($cutoff) {
                $q2->whereIn('status', ['success', 'partially_refunded'])
                    ->where(function ($q3) use ($cutoff) {
                        $q3->where('created_at', '>=', $cutoff)
                            ->orWhere('updated_at', '>=', $cutoff)
                            ->orWhere('paid_at', '>=', $cutoff);
                    });
            })->orWhereIn('status', ['refund_pending', 'partially_refunded']);
        });

        if ($gateway) {
            $query->where('gateway', $gateway);
        }

        $payments = $query->get();

        $this->info("Found {$payments->count()} successful payments to check for refunds");

        foreach ($payments as $payment) {
            $this->results['checked']++;
            $this->reconcileRefund($payment, $paystack, $flutterwave, $dryRun);
        }

        // Also check refund requests that are still pending/completed
        // Stuck approved/processing requests are in scope at any
        // age; completed ones inside the lookback by last touch.
        $refundQuery = RefundRequest::where(function ($q) use ($cutoff) {
            $q->whereIn('status', ['approved', 'processing'])
                ->orWhere(fn ($q2) => $q2->where('status', 'completed')
                    ->where('updated_at', '>=', $cutoff));
        });

        $refundRequests = $refundQuery->get();
        $this->info("Found {$refundRequests->count()} refund requests to verify");

        foreach ($refundRequests as $refundRequest) {
            $this->results['checked']++;
            $this->reconcileRefundRequest($refundRequest, $paystack, $flutterwave, $dryRun);
        }

        // Summary
        $this->newLine();
        $this->info("Refund reconciliation complete:");
        $this->table(
            ['Metric', 'Count'],
            [
                ['Checked', $this->results['checked']],
                ['Matched', $this->results['matched']],
                ['Discrepancies', $this->results['discrepancies']],
                ['Tickets Voided', $this->results['tickets_voided']],
                ['Skipped', $this->results['skipped']],
            ]
        );

        if ($this->results['discrepancies'] > 0) {
            Log::warning('Refund reconciliation found discrepancies', [
                'count' => $this->results['discrepancies'],
                'hours' => $hours,
            ]);
        }

        return $this->results['discrepancies'] > 0 ? Command::FAILURE : Command::SUCCESS;
    }

    private function reconcileRefund(
        Payment $payment,
        PaystackService $paystack,
        FlutterwaveService $flutterwave,
        bool $dryRun,
    ): void {
        // Payment::gateway is enum-cast; normalize before string
        // matches (matching the enum against strings silently
        // reconciled nothing — every payment threw "unknown gateway"
        // and was skipped).
        $gateway = $payment->gateway?->value ?? (string) $payment->gateway;
        $reference = $payment->payment_intent_id ?? $payment->gateway_reference;

        if (! $reference && ! $payment->gateway_transaction_id) {
            $this->results['skipped']++;
            return;
        }

        try {
            // verify*() return the UNWRAPPED data object.
            // Flutterwave verifies by transaction id, not tx_ref
            // (verifyTransaction($reference) 404s); fall back to
            // verify-by-reference only when no id was recorded.
            $data = match ($gateway) {
                'paystack' => $paystack->verifyTransaction((string) $reference),
                'flutterwave' => $payment->gateway_transaction_id
                    ? $flutterwave->verifyTransaction((string) $payment->gateway_transaction_id)
                    : $flutterwave->verifyByReference((string) $reference),
                default => throw new \RuntimeException("Unknown gateway: {$gateway}"),
            };
            $verification = ['data' => is_array($data) ? $data : []];
        } catch (\Throwable $e) {
            $this->error("Payment {$payment->id}: gateway verification failed - {$e->getMessage()}");
            $this->results['skipped']++;
            return;
        }

        $data = \App\Features\Checkout\Services\GatewayVerification::data($verification);
        $rawStatus = strtolower((string) ($data['status'] ?? ''));

        // Refunded amount in major units when the gateway reports
        // one (Paystack refunded_amount is kobo; Flutterwave
        // amount_refunded is major).
        $refundedAmount = null;
        if ($gateway === 'paystack' && is_numeric($data['refunded_amount'] ?? null)) {
            $refundedAmount = ((float) $data['refunded_amount']) / 100;
        } elseif ($gateway === 'flutterwave' && is_numeric($data['amount_refunded'] ?? null)) {
            $refundedAmount = (float) $data['amount_refunded'];
        }

        $isRefunded = in_array($rawStatus, ['refunded', 'reversed', 'partially_refunded'], true)
            || ($refundedAmount !== null && $refundedAmount > 0)
            || ! empty($data['refund'])
            || ! empty($data['refunds']);

        if (! $isRefunded) {
            $this->results['matched']++;
            return;
        }

        $order = Order::find($payment->order_id);

        if (! $order) {
            $this->error("Payment {$payment->id}: order not found");
            $this->results['discrepancies']++;
            return;
        }

        // Already recorded locally at/above the gateway amount:
        // matched, not a discrepancy (and never double-count).
        $localRefunded = (float) ($payment->refunded_amount ?? 0);
        if ($refundedAmount !== null
            && (int) round($localRefunded * 100) >= (int) round($refundedAmount * 100)
            && in_array($payment->status?->value ?? (string) $payment->status, ['refunded', 'partially_refunded'], true)) {
            $this->results['matched']++;
            return;
        }

        $paidAmount = (float) $payment->amount;
        // Unknown amount + refunded status = full refund; a known
        // amount below the paid total is partial (tickets stay).
        $fully = $refundedAmount === null
            || (int) round($refundedAmount * 100) >= (int) round($paidAmount * 100);
        $effectiveAmount = $fully ? $paidAmount : $refundedAmount;

        $this->info("Payment {$payment->id}: gateway shows REFUNDED ({$effectiveAmount}) but local status is '{$order->status}'");
        $this->results['discrepancies']++;

        if (! $dryRun) {
            $voided = 0;
            if ($fully) {
                $validTickets = Ticket::where('order_id', $order->id)
                    ->where('status', 'valid')
                    ->get();
                foreach ($validTickets as $ticket) {
                    $ticket->update([
                        'status' => 'void',
                        'refund_status' => 'reconciliation_void',
                    ]);
                    $voided++;
                }
                $this->results['tickets_voided'] += $voided;
            }

            $payment->update([
                'status' => $fully ? 'refunded' : 'partially_refunded',
                'refunded_amount' => $effectiveAmount,
                'is_fully_refunded' => $fully,
                'refunded_at' => $payment->refunded_at ?? now(),
                'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
            ]);

            $order->update(['status' => $fully ? 'refunded' : 'partially_refunded']);

            AuditLog::create([
                'action' => 'refund_reconciliation_detected',
                'target_type' => Payment::class,
                'target_id' => $payment->id,
                'user_id' => null,
                'context' => [
                    'type' => 'missed_refund_webhook',
                    'payment_id' => $payment->id,
                    'order_id' => $order->id,
                    'gateway' => $gateway,
                    'tickets_voided' => $voided,
                    'gateway_data' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
                ],
                'ip_address' => '0.0.0.0',
            ]);
        }
    }

    private function reconcileRefundRequest(
        RefundRequest $refundRequest,
        PaystackService $paystack,
        FlutterwaveService $flutterwave,
        bool $dryRun,
    ): void {
        // If we have a gateway refund ID, verify it exists at the provider
        $gatewayRefundId = $refundRequest->payment_gateway_refund_id;

        if (!$gatewayRefundId) {
            $this->results['skipped']++;
            return;
        }

        // For now, just log that we verified the refund request exists
        // In production, you would query the gateway's refund API
        $this->results['matched']++;
    }
}
