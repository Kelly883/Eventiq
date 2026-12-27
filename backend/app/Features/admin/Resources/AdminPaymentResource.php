<?php

namespace App\Features\admin\Resources;

use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentStatus;
use Illuminate\Http\Resources\Json\JsonResource;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** Matches TS AdminPayment. Amounts are decimal strings. */
class AdminPaymentResource extends JsonResource
{
    /** Cached schema probe: [hasTable, columns[]] — checked once per process. */
    private static ?array $refundSchema = null;

    public function toArray($request): array
    {
        /** @var Payment $payment */
        $payment = $this->resource;
        $pendingRefund = $this->pendingRefund($payment);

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
            // request (maker-checker in RefundService). Amount/
            // currency/reason are the REQUEST's (often a partial
            // refund), not the full payment's; count > 1 warns the
            // admin that approving settles only the latest request.
            'pendingRefundRequestId' => $pendingRefund['id'] ?? null,
            'pendingRefundAmount' => $pendingRefund['amount'] ?? null,
            'pendingRefundCurrency' => $pendingRefund['currency'] ?? null,
            'pendingRefundReason' => $pendingRefund['reason'] ?? null,
            'pendingRefundCount' => $pendingRefund['count'] ?? 0,
        ];
    }

    /**
     * Latest pending refund summary + pending count. The controller
     * batch-attaches `pending_refund` for list pages (one query per
     * page); this fallback single query covers standalone use.
     *
     * @return array{id:string,amount:?string,currency:?string,reason:?string,count:int}|null
     */
    private function pendingRefund(Payment $payment): ?array
    {
        $attributes = $payment->getAttributes();
        if (array_key_exists('pending_refund', $attributes)) {
            return $attributes['pending_refund'];
        }

        self::$refundSchema ??= $this->probeRefundSchema();
        [$hasTable, $columns] = self::$refundSchema;
        if (! $hasTable) {
            return null;
        }
        $select = array_values(array_intersect(
            ['id', 'refund_amount', 'requested_amount', 'currency', 'reason', 'created_at'],
            $columns
        ));
        $query = DB::table('refund_requests')
            ->where('payment_id', $payment->id)
            ->where('status', 'pending');
        if (in_array('deleted_at', $columns, true)) {
            $query->whereNull('deleted_at');
        }
        if (in_array('created_at', $columns, true)) {
            $query->orderByDesc('created_at');
        }
        $rows = $query->get($select ?: ['id']);
        if ($rows->isEmpty()) {
            return null;
        }
        $latest = $rows->first();
        $amount = $latest->refund_amount ?? $latest->requested_amount ?? null;

        return [
            'id' => (string) $latest->id,
            'amount' => $amount !== null ? bcadd(trim((string) $amount), '0', 2) : null,
            'currency' => isset($latest->currency) && $latest->currency
                ? strtoupper((string) $latest->currency)
                : ($payment->currency ?? 'NGN'),
            'reason' => $latest->reason ?? null,
            'count' => $rows->count(),
        ];
    }

    /** @return array{0:bool,1:string[]} */
    private function probeRefundSchema(): array
    {
        if (! Schema::hasTable('refund_requests') || ! Schema::hasColumn('refund_requests', 'payment_id')) {
            return [false, []];
        }

        return [true, Schema::getColumnListing('refund_requests')];
    }
}
