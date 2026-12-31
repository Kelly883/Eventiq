<?php

namespace App\Features\Payment\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Contracts\PaymentGatewayContract;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentStatus;
use InvalidArgumentException;

class PaymentService
{
    /**
     * @var array<string, PaymentGatewayContract>
     */
    protected array $gateways;

    public function __construct(array $gateways = [])
    {
        $this->gateways = $gateways;
    }

    public function initialize(string $gateway, array $data): array
    {
        $service = $this->resolveGateway($gateway);

        return $service->initializeTransaction($data);
    }

    public function confirmPayment(string $gateway, string $reference, Order $order, Payment $payment): Payment
    {
        $service = $this->resolveGateway($gateway);

        $verification = $service->verifyTransaction($reference);

        $verification = is_array($verification) ? $verification : [];
        $mapped = \App\Features\Checkout\Services\GatewayVerification::status($gateway, $verification);

        $status = match ($mapped) {
            'success' => PaymentStatus::SUCCESS,
            'failed' => PaymentStatus::FAILED,
            'abandoned' => PaymentStatus::CANCELLED,
            default => PaymentStatus::PENDING, // unknown stays pending
        };

        if ($status === PaymentStatus::SUCCESS) {
            $mismatch = \App\Features\Checkout\Services\GatewayVerification::mismatchReason(
                $gateway, $verification, $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), $gateway,
            );
            if ($mismatch !== null) {
                $status = PaymentStatus::PENDING;
            }
        }

        if (in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
            return $payment->fresh();
        }

        // Audit #102/#104: never complete/fulfil (or mark the money
        // success) for a cancelled/deleted/unpublished event. Leave
        // the payment pending; webhook/reconciliation completion
        // owns the exactly-once auto-refund for this state.
        if ($status === PaymentStatus::SUCCESS && $order->status !== 'completed'
            && ! \App\Features\Payment\Support\EventCompletionGate::eventIsSaleable($order->event_id)) {
            $payment->update([
                'status' => PaymentStatus::PENDING->value,
                'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
                'gateway_transaction_id' => \App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
                    ?? $payment->gateway_transaction_id,
            ]);

            return $payment->fresh();
        }

        $payment->update([
            'status' => $status->value,
            'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
            'gateway_transaction_id' => \App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
                ?? $payment->gateway_transaction_id,
            'paid_at' => $status === PaymentStatus::SUCCESS ? now() : $payment->paid_at,
        ]);

        if ($status === PaymentStatus::SUCCESS) {
            if (in_array($order->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
                $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
                if (! $inventory->reReserveOrder($order) || ! $pricing->reReserveOrder($order)) {
                    return $payment->fresh();
                }
            }
            if ($order->status !== 'completed') {
                $order->update(['status' => 'completed']);
            }
            app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->fulfil($order->fresh());
        } elseif ($status !== PaymentStatus::PENDING && $order->status === 'pending') {
            $order->update([
                'status' => $status === PaymentStatus::CANCELLED ? 'abandoned' : 'failed',
            ]);
        }

        return $payment->fresh();
    }

    protected function resolveGateway(string $gateway): PaymentGatewayContract
    {
        if (! isset($this->gateways[$gateway])) {
            throw new InvalidArgumentException("Unsupported gateway: {$gateway}");
        }

        return $this->gateways[$gateway];
    }
}