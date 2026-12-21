<?php

namespace App\Features\admin\Resources;

use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentStatus;
use Illuminate\Http\Resources\Json\JsonResource;

/** Matches TS AdminPayment. Amounts are decimal strings. */
class AdminPaymentResource extends JsonResource
{
    public function toArray($request): array
    {
        /** @var Payment $payment */
        $payment = $this->resource;

        return [
            'id' => (string) $payment->id,
            'orderId' => $payment->order_id ? (string) $payment->order_id : null,
            'amount' => (string) $payment->amount,
            'currency' => $payment->currency ?? 'NGN',
            'paymentMethod' => $payment->payment_method,
            'gateway' => $payment->gateway instanceof PaymentGateway
                ? $payment->gateway->value
                : $payment->gateway,
            'status' => $payment->status instanceof PaymentStatus
                ? $payment->status->value
                : $payment->status,
            'gatewayResponseCode' => $payment->gateway_response_code,
            'gatewayReference' => $payment->gateway_reference,
            'timestamp' => $payment->created_at?->toIso8601String(),
            'buyerEmail' => $payment->customer_email,
            'fraudDetectionMethod' => $payment->fraud_detection_method,
            'refundedAmount' => $payment->refunded_amount !== null ? (string) $payment->refunded_amount : null,
            'isFullyRefunded' => (bool) $payment->is_fully_refunded,
            'refundReason' => $payment->refund_reason,
            'settledAt' => $payment->settled_at?->toIso8601String(),
            'paidAt' => $payment->paid_at?->toIso8601String(),
            'fees' => $payment->fees !== null ? (string) $payment->fees : null,
            'netAmount' => $payment->net_amount !== null ? (string) $payment->net_amount : null,
            // Step 238: real pending refund request for this payment,
            // so the reconciliation refund action approves that
            // request (maker-checker in RefundService). Null when no
            // refund awaits review.
            'pendingRefundRequestId' => $this->pendingRefundRequestId($payment),
        ];
    }

    private function pendingRefundRequestId(Payment $payment): ?string
    {
        if (! \Illuminate\Support\Facades\Schema::hasTable('refund_requests')
            || ! \Illuminate\Support\Facades\Schema::hasColumn('refund_requests', 'payment_id')) {
            return null;
        }
        $query = \Illuminate\Support\Facades\DB::table('refund_requests')
            ->where('payment_id', $payment->id)
            ->where('status', 'pending')
            ->orderByDesc('created_at');
        if (\Illuminate\Support\Facades\Schema::hasColumn('refund_requests', 'deleted_at')) {
            $query->whereNull('deleted_at');
        }
        $id = $query->value('id');

        return $id !== null ? (string) $id : null;
    }
}
