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

        // Find all payments that are pending, processing, or in ambiguous states
        $query = Payment::whereIn('status', ['pending', 'processing', 'initiated'])
            ->where('created_at', '>=', $cutoff);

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

        $rawStatus = match ($gateway) {
            'paystack' => (string) data_get($verification, 'data.status', data_get($verification, 'status', '')),
            'flutterwave' => (string) data_get($verification, 'data.status', data_get($verification, 'status', '')),
        };

        $status = match ($gateway) {
            'paystack' => match ($rawStatus) {
                'success' => 'success',
                'failed' => 'failed',
                'abandoned' => 'abandoned',
                default => 'unknown',
            },
            'flutterwave' => match ($rawStatus) {
                'successful', 'completed' => 'success',
                'failed' => 'failed',
                'pending' => 'pending',
                default => 'unknown',
            },
        };

        // Verify amount
        $rawAmount = data_get($verification, 'data.amount');
        if ($rawAmount !== null) {
            $verifiedAmount = (float) $rawAmount;
            if ($gateway === 'paystack') {
                $verifiedAmount = $verifiedAmount / 100;
            }
            $orderAmount = (float) $payment->amount;
            $allowedDiff = max(0.01, $orderAmount * 0.005);

            if (abs($verifiedAmount - $orderAmount) > $allowedDiff) {
                $this->error("Payment {$payment->id}: amount mismatch (expected {$orderAmount}, gateway {$verifiedAmount})");
                $this->results['discrepancies']++;
                $this->logDiscrepancy($payment, 'amount_mismatch', $verification, $dryRun);
                return;
            }
        }

        // Verify currency
        $gatewayCurrency = match ($gateway) {
            'paystack' => (string) data_get($verification, 'data.currency', ''),
            'flutterwave' => (string) data_get($verification, 'data.currency', ''),
        };

        if ($gatewayCurrency && strtoupper($gatewayCurrency) !== strtoupper($payment->currency ?? '')) {
            $this->error("Payment {$payment->id}: currency mismatch (expected {$payment->currency}, gateway {$gatewayCurrency})");
            $this->results['discrepancies']++;
            $this->logDiscrepancy($payment, 'currency_mismatch', $verification, $dryRun);
            return;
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
        $order = Order::find($payment->order_id);

        if (!$order) {
            $this->error("Payment {$payment->id}: order {$payment->order_id} not found");
            $this->results['discrepancies']++;
            return;
        }

        // Already completed - idempotent, no action needed
        if ($order->status === 'completed') {
            $this->results['matched']++;
            return;
        }

        // Amount + currency already verified above, fulfilment is
        // idempotent (existing tickets are returned untouched), so a
        // gateway-confirmed success is safe to complete locally. This
        // is the resolution path for saved-method charges left pending
        // by a transport error or an unanswered requires-action.
        $this->info("Payment {$payment->id}: gateway SUCCESS, completing order {$order->id}");
        $this->results['matched']++;

        // A released pricing-window reservation (expired/failed order) must
        // fit again before completing, or the window quantity oversells.
        $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
        if ($pricing->orderNeedsReReserve($order) && ! $pricing->canReReserveOrder($order)) {
            $this->error("Payment {$payment->id}: pricing window quantity exhausted for order {$order->id} - manual refund required");
            $this->results['discrepancies']++;
            if (!$dryRun) {
                $this->logDiscrepancy($payment, 'pricing_window_exhausted', $verification, false);
            }
            return;
        }

        if (!$dryRun) {
            $pricing->reReserveOrder($order);
            $payment->update([
                'status' => 'success',
                'action_type' => null,
                'paid_at' => $payment->paid_at ?? now(),
                'gateway_transaction_id' => (string) (data_get($verification, 'data.id') ?? $payment->gateway_transaction_id ?? '') ?: null,
            ]);
            if ($order->status !== 'completed') {
                $order->update(['status' => 'completed']);
            }
            app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->fulfil($order);
            if ($order->save_payment_method && $order->user) {
                app(\App\Features\Payment\Services\PaymentMethodCaptureService::class)
                    ->capture($order->user, (string) $payment->gateway, $verification);
            }
            $this->logDiscrepancy($payment, 'missed_webhook_success_recovered', $verification, false);
        }
    }

    private function handleGatewayFailure(Payment $payment, array $verification, bool $dryRun): void
    {
        $order = Order::find($payment->order_id);

        if (!$order || $order->status === 'completed') {
            $this->info("Payment {$payment->id}: gateway FAILED but order already completed — ignoring");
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

            if ($order->status !== 'failed'
                && ! Payment::where('order_id', $order->id)->where('status', 'success')->exists()) {
                $order->update(['status' => 'failed']);
            }
        }

        $this->results['failed']++;
    }

    private function handleGatewayAbandoned(Payment $payment, array $verification, bool $dryRun): void
    {
        $order = Order::find($payment->order_id);

        if (!$order || $order->status === 'completed') {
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
        array_walk_recursive($gatewayData, function (&$value, $key) {
            if (is_string($key) && preg_match('/authorization_code|token|otp|pin/i', $key)) {
                $value = '[redacted]';
            }
        });
        AuditLog::create([
            'action' => "payment_reconciliation_discrepancy",
            'target_type' => Payment::class,
            'target_id' => $payment->id,
            'user_id' => null,
            'context' => [
                'type' => $type,
                'payment_id' => $payment->id,
                'order_id' => $payment->order_id,
                'local_status' => $payment->status,
                'gateway' => $payment->gateway,
                'dry_run' => $dryRun,
                'gateway_data' => $gatewayData,
            ],
            'ip_address' => '0.0.0.0',
        ]);
    }
}
