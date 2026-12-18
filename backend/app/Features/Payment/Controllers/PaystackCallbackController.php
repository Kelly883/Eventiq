<?php

namespace App\Features\Payment\Controllers;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Jobs\SendPaymentConfirmationJob;
use App\Features\Payment\Services\PaystackService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\DB;

class PaystackCallbackController
{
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
        if ($status === 'success') {
            $mismatch = \App\Features\Checkout\Services\GatewayVerification::mismatchReason(
                'paystack', $verification, $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), 'paystack',
            );
            if ($mismatch !== null) {
                Log::warning('Paystack callback verification mismatch', [
                    'reference' => $reference, 'reason' => $mismatch,
                    'expected_amount' => $payment->amount,
                ]);
                $status = 'pending'; // not proven paid; reconciliation resolves
            }
        }

        $paymentStatus = $payment->status?->value ?? (string) $payment->status;
        if (! in_array($paymentStatus, ['success', 'refunded', 'partially_refunded', 'charged_back'], true)
            && ! ($order && in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true))) {
            DB::transaction(function () use ($payment, $order, $status, $verification) {
                $lockedOrder = $order
                    ? Order::whereKey($order->id)->lockForUpdate()->first()
                    : null;
                if ($lockedOrder && in_array($lockedOrder->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
                    return;
                }

                if ($status === 'success') {
                    // Late success after expiry/failure must re-reserve.
                    if ($lockedOrder && in_array($lockedOrder->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                        $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
                        $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
                        if (! $inventory->reReserveOrder($lockedOrder) || ! $pricing->reReserveOrder($lockedOrder)) {
                            Log::error('Paystack callback: late payment inventory exhausted, manual refund required', [
                                'order_id' => $lockedOrder->id,
                            ]);
                            return;
                        }
                    }
                    $payment->update([
                        'status' => 'success',
                        'gateway_response' => $verification,
                        'gateway_transaction_id' => \App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
                            ?? $payment->gateway_transaction_id,
                        'paid_at' => $payment->paid_at ?? now(),
                        'last_error' => null,
                    ]);
                    if ($lockedOrder && $lockedOrder->status !== 'completed') {
                        $lockedOrder->update(['status' => 'completed']);
                    }
                    if ($lockedOrder) {
                        app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->fulfil($lockedOrder->fresh());
                    }
                } elseif ($status === 'pending') {
                    $payment->update(['gateway_response' => $verification]);
                } else {
                    $payment->update([
                        'status' => $status,
                        'gateway_response' => $verification,
                        'last_error' => $status,
                    ]);
                    if ($lockedOrder && $lockedOrder->status === 'pending') {
                        $lockedOrder->update(['status' => $status === 'abandoned' ? 'abandoned' : 'failed']);
                    }
                }
            });

            // Confirmation email only on proven success.
            if ($status === 'success' && $order && $order->fresh()->status === 'completed') {
                SendPaymentConfirmationJob::dispatch($payment->order_id);
            }
        } elseif ($order && $order->status === 'completed') {
            app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->healIfNeeded($order);
        }

        $frontendBase = rtrim(config('app.frontend_url', '/'), '/');
        $successUrl = $frontendBase . '/payment/success?reference=' . $reference;
        $failureUrl = $frontendBase . '/payment/failed?reference=' . $reference;

        $finalStatus = $payment->fresh()->status?->value ?? (string) $payment->status;

        return redirect()->away($finalStatus === 'success' ? $successUrl : $failureUrl);
    }
}
