<?php

namespace App\Features\Payment\Controllers;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Jobs\SendPaymentConfirmationJob;
use App\Features\Payment\Services\PaystackService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use App\Features\Payment\Concerns\CompletesVerifiedPayment;
use App\Services\PaymentGatewayService;
use Illuminate\Support\Facades\Log;

class PaystackCallbackController
{
    use CompletesVerifiedPayment;

    public function __construct(private PaystackService $paystack)
    {
    }

    public function handle(Request $request): RedirectResponse
    {
        $reference = (string) $request->query('reference', '');

        if ($reference === '') {
            return redirect()->away('/?payment=error&reason=missing_reference');
        }

        $payment = Payment::query()
            ->where('gateway', PaymentGateway::PAYSTACK)
            ->where('gateway_reference', $reference)
            ->first();

        if (! $payment) {
            Log::warning('Paystack callback: payment not found', ['reference' => $reference]);
            return redirect()->away('/?payment=error&reason=payment_not_found');
        }

        try {
            $verification = $this->paystack->verifyTransaction($reference);
            $verification = is_array($verification) ? $verification : [];
        } catch (\Throwable $e) {
            Log::error('Paystack callback verification failed: ' . $e->getMessage(), ['reference' => $reference]);
            return redirect()->away('/?payment=error&reason=verification_failed');
        }

        $status = \App\Features\Checkout\Services\GatewayVerification::status('paystack', $verification);
        $order = $payment->order_id ? Order::find($payment->order_id) : null;

        // Exact money match for a claimed success; unknown statuses stay
        // pending; terminal orders are never resurrected or downgraded.
        $isLate = $order && in_array($order->status, ['expired', 'failed', 'abandoned', 'cancelled'], true);
        if ($status === 'success') {
            $mismatch = \App\Features\Checkout\Services\GatewayVerification::mismatchReason(
                'paystack', $verification, $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), 'paystack',
            );
            if ($mismatch !== null) {
                Log::warning('paystack callback verification mismatch', [
                    'reference' => $reference, 'reason' => $mismatch,
                    'expected_amount' => $payment->amount,
                ]);
                if ($isLate) {
                    // Money arrived for an order we will not fulfil at
                    // that amount/reference: refund what arrived
                    // (exactly-once protocol; failure leaves
                    // refund_pending for webhook/reconcile retry).
                    try {
                        app(PaymentGatewayService::class)->refundLatePayment(
                            $order, $payment, 'paystack',
                            (string) (\App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
                                ?? $payment->gateway_transaction_id ?? ''),
                            \App\Features\Checkout\Services\GatewayVerification::amountMajor('paystack', $verification)
                                ?? (float) $payment->amount,
                            'Order expired before payment completed - automatic full refund',
                            $verification, null, $this->paystack,
                        );
                    } catch (\Throwable $e) {
                        Log::error('paystack callback late-payment refund failed; will reconcile on retry', [
                            'order_id' => $order->id, 'error' => $e->getMessage(),
                        ]);
                    }
                    $status = 'pending';
                } else {
                    $status = 'pending'; // not proven paid; reconciliation resolves
                }
            }
        }

        $paymentStatus = $payment->status?->value ?? (string) $payment->status;
        if (in_array($paymentStatus, ['refunded', 'partially_refunded', 'charged_back'], true)
            || ($order && in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true))) {
            // Terminal money state: never resurrect or downgrade.
        } elseif ($paymentStatus === 'success' && $order?->status === 'completed') {
            if (! Payment::where('order_id', $order->id)->where('status', 'refund_pending')->exists()) {
                app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->healIfNeeded($order);
            }
        } elseif ($paymentStatus === 'success' && ! $order) {
            // Nothing to complete.
        } else {
            // Shared atomic completion: payment success is recorded
            // only with order completion + fulfilment in one
            // transaction; late payments re-reserve or auto-refund.
            // A success payment on a non-completed order heals here.
            try {
                $completed = $this->applyVerifiedWebhookStatus(
                    'paystack', $this->paystack, $payment, $order,
                    $verification, $status, $reference, ''
                );
                if ($status === 'success' && $completed) {
                    SendPaymentConfirmationJob::dispatch($payment->order_id);
                }
            } catch (\Throwable $e) {
                // Fulfilment/refund failure rolled back / left
                // refund_pending; webhook + reconciliation retry.
                Log::error('paystack callback completion failed; will retry via webhook/reconciliation', [
                    'reference' => $reference, 'error' => $e->getMessage(),
                ]);
            }
        }

        $frontendBase = rtrim(config('app.frontend_url', '/'), '/');
        $successUrl = $frontendBase . '/payment/success?reference=' . $reference;
        $failureUrl = $frontendBase . '/payment/failed?reference=' . $reference;

        $finalStatus = $payment->fresh()->status?->value ?? (string) $payment->status;

        return redirect()->away($finalStatus === 'success' ? $successUrl : $failureUrl);
    }
}
