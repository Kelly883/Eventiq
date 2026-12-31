<?php

namespace App\Features\Payment\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Services\OrderFulfilmentService;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentMethodStatus;
use App\Features\Payment\Models\PaymentMethod;
use App\Models\AuditLog;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;

/**
 * Charges a saved payment method and completes requires-action charges.
 * Amount is always derived server-side by the caller (order total);
 * there is deliberately no public arbitrary-amount endpoint. Idempotent
 * per reference and per already-paid order. The chargeable token and
 * any submitted OTP/PIN are never logged or audited.
 */
class SavedPaymentMethodChargeService
{
    /** Customer actions a gateway can demand mid-charge. */
    public const ACTION_TYPES = ['send_otp', 'send_pin', 'send_phone', 'send_birthday', 'open_url', 'pending'];

    public const MAX_ACTION_ATTEMPTS = 5;

    public function __construct(
        private PaystackService $paystack,
        private FlutterwaveService $flutterwave,
    ) {
    }

    /**
     * @return array{status: string, payment: Payment, requires_action: bool, action: ?array, message: ?string, idempotent: bool}
     *         status: success|failed|requires_action|pending
     */
    public function charge(
        User $user,
        PaymentMethod $method,
        int $amountMinor,
        string $currency,
        string $reference,
        ?Order $order = null,
        ?string $idempotencyKey = null,
    ): array {
        if ($method->user_id !== $user->id) {
            throw ValidationException::withMessages([
                'payment_method_id' => 'Payment method does not belong to you.',
            ]);
        }
        if (! $method->isChargeable()) {
            throw ValidationException::withMessages([
                'payment_method_id' => $method->isExpired()
                    ? 'This payment method has expired.'
                    : 'This payment method cannot be charged (not reusable or not active).',
            ]);
        }
        if ($amountMinor <= 0) {
            throw ValidationException::withMessages(['amount' => 'Amount must be positive.']);
        }
        $currency = strtoupper($currency);
        if ($method->currency && strtoupper($method->currency) !== $currency) {
            throw ValidationException::withMessages([
                'currency' => 'Payment method currency does not match the order currency.',
            ]);
        }
        if ($order) {
            if ($order->user_id !== $user->id) {
                throw ValidationException::withMessages(['order_id' => 'Order does not belong to you.']);
            }
            // Amount/currency must be the server-computed order total;
            // a mismatch means caller bug or tampering, never charge.
            if ((int) round(((float) $order->total_amount) * 100) !== $amountMinor
                || strtoupper((string) $order->currency) !== $currency) {
                throw ValidationException::withMessages(['amount' => 'Amount does not match the order total.']);
            }
            // Already-paid guard: a second reference must not double-charge
            // a completed order (double-click, retry with a fresh key).
            if (in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
                throw ValidationException::withMessages(['order_id' => 'This order can no longer be charged.']);
            }
            if (Payment::where('order_id', $order->id)->where('status', 'refund_pending')->exists()) {
                throw ValidationException::withMessages([
                    'order_id' => 'A refund is in progress for this order; it cannot be charged again yet.',
                ]);
            }
            $paid = Payment::where('order_id', $order->id)->where('status', 'success')->first();
            if ($paid || $order->status === 'completed') {
                return $this->result($paid ?? Payment::where('order_id', $order->id)->latest()->firstOrFail(), idempotent: true);
            }
        }

        $existing = $this->findExisting($user, $reference, $idempotencyKey);
        if ($existing) {
            return $this->result($existing, idempotent: true);
        }

        try {
            $payment = Payment::create([
                'order_id' => $order?->id,
                'user_id' => $user->id,
                'event_id' => $order?->event_id,
                'payment_method_id' => $method->id,
                'payment_intent_id' => $reference,
                'gateway_reference' => $reference,
                'amount' => $amountMinor / 100,
                'currency' => $currency,
                'status' => 'processing',
                'gateway' => $method->gateway->value,
                'payment_method' => $method->type->value,
                'customer_email' => $user->email,
                'idempotency_key' => $idempotencyKey,
            ]);
        } catch (QueryException) {
            // Concurrent identical charge won the unique-reference race;
            // return its payment instead of charging twice.
            $winner = $this->findExisting($user, $reference, $idempotencyKey);
            if ($winner) {
                return $this->result($winner, idempotent: true);
            }
            throw ValidationException::withMessages(['reference' => 'Charge already in progress.']);
        }

        try {
            $response = $method->gateway === PaymentGateway::PAYSTACK
                ? $this->paystack->chargeAuthorization(
                    $method->chargeToken(), $user->email, $amountMinor, $reference, $currency,
                    ['order_id' => $order?->id, 'payment_method_id' => $method->id]
                )
                : $this->flutterwave->chargeToken(
                    $method->chargeToken(), $user->email,
                    number_format($amountMinor / 100, 2, '.', ''),
                    $reference, $currency,
                    ['order_id' => $order?->id, 'payment_method_id' => $method->id]
                );
        } catch (\Throwable $e) {
            // Transport failure is ambiguous: the gateway may have taken
            // the money. Marking failed would invite a double-charge on
            // retry, so stay pending for reconciliation to resolve.
            Log::error('Saved method charge gateway error', [
                'reference' => $reference, 'gateway' => $method->gateway->value, 'error' => $e->getMessage(),
            ]);
            $payment->update(['status' => 'pending', 'last_error' => 'gateway_error_unknown']);
            $this->audit($user, $method, $payment, 'pending');

            return $this->result($payment->fresh(), message: 'Payment is being confirmed. Please do not retry yet.');
        }

        return $this->finalize($user, $method, $payment, $response);
    }

    /**
     * Submit the customer action (OTP/PIN/phone/birthday) a gateway
     * demanded, or poll a pending Flutterwave charge. Terminal payments
     * return their current state unchanged (idempotent). The submitted
     * value is passed to the gateway and never persisted or logged.
     */
    public function submitAction(User $user, Payment $payment, string $actionType, ?string $value = null): array
    {
        if ($payment->user_id !== $user->id) {
            throw ValidationException::withMessages(['payment_id' => 'Payment not found.']);
        }
        $status = $payment->status?->value ?? (string) $payment->status;
        if (in_array($status, ['success', 'failed', 'cancelled', 'abandoned', 'refunded', 'partially_refunded', 'charged_back'], true)) {
            return $this->result($payment, idempotent: true);
        }
        if ($status === 'refund_pending') {
            // Never submit/poll a charge whose money is being
            // refunded: a success here would fulfil over the refund.
            return $this->result($payment, idempotent: true,
                message: 'A refund is in progress for this payment.');
        }
        if (! $payment->payment_method_id) {
            throw ValidationException::withMessages(['payment_id' => 'Payment was not made with a saved payment method.']);
        }
        $expected = $payment->action_type;
        if ($expected === 'open_url') {
            throw ValidationException::withMessages([
                'action_type' => 'Complete authorization at the gateway URL; the result arrives by webhook or reconciliation.',
            ]);
        }
        // Paystack demands one specific action; a mismatched submit would
        // burn OTP attempts at the gateway, so reject it locally.
        if ($expected && $expected !== 'pending' && $actionType !== $expected) {
            throw ValidationException::withMessages([
                'action_type' => "This charge is waiting for {$expected}.",
            ]);
        }
        if ((int) $payment->action_attempts >= self::MAX_ACTION_ATTEMPTS) {
            throw ValidationException::withMessages([
                'action_type' => 'Too many attempts for this charge. Start a new checkout.',
            ]);
        }
        if ($actionType !== 'pending' && ($value === null || trim($value) === '')) {
            throw ValidationException::withMessages(['value' => 'A value is required for this action.']);
        }

        $method = PaymentMethod::withTrashed()->find($payment->payment_method_id);
        $reference = $payment->gateway_reference ?? $payment->payment_intent_id;
        // Atomic attempt claim: parallel submits cannot exceed cap.
        $claimed = \App\Features\Checkout\Models\Payment::whereKey($payment->id)
            ->where('action_attempts', '<', self::MAX_ACTION_ATTEMPTS)
            ->increment('action_attempts');
        if ($claimed === 0) {
            throw ValidationException::withMessages([
                'action_type' => 'Too many attempts for this charge. Start a new checkout.',
            ]);
        }

        try {
            $response = match (true) {
                $payment->gateway === PaymentGateway::PAYSTACK
                    => $this->paystack->submitChargeAction($actionType, $reference, (string) $value),
                $actionType === 'send_otp' && $payment->gateway_transaction_id
                    => $this->flutterwave->validateCharge(
                        (string) $payment->gateway_transaction_id,
                        (string) $value,
                        data_get($payment->gateway_response, 'data.flw_ref')
                    ),
                // Flutterwave tokenized charges have no submit step in the
                // normal path: poll the authoritative verify endpoint.
                default => ['status' => 'success', 'data' => $this->flutterwave->verifyByReference($reference)],
            };
        } catch (\Throwable $e) {
            // Ambiguous again: stay pending/requires-action, do not fail
            // an order the gateway may have paid.
            Log::error('Saved method charge action submit error', [
                'reference' => $reference, 'action_type' => $actionType, 'error' => $e->getMessage(),
            ]);

            return $this->result($payment->fresh(), message: 'Could not confirm with the gateway. Please try again shortly.');
        }

        return $this->finalize($user, $method, $payment->fresh(), $response);
    }

    /** Apply a gateway response to payment + method + order. */
    private function finalize(User $user, ?PaymentMethod $method, Payment $payment, array $response): array
    {
        $gateway = $payment->gateway instanceof PaymentGateway
            ? $payment->gateway
            : PaymentGateway::from((string) $payment->gateway);
        [$status, $action, $message] = $this->interpret($gateway, $response);

        // Never let a late/duplicate response downgrade a paid
        // payment, and never fulfil over an in-flight refund.
        $current = $payment->fresh()->status?->value ?? (string) $payment->status;
        if ($current === 'success') {
            return $this->result($payment->fresh(), idempotent: true);
        }
        if (in_array($current, ['refund_pending', 'refunded', 'partially_refunded', 'charged_back'], true)) {
            return $this->result($payment->fresh(), idempotent: true,
                message: 'A refund is in progress for this payment.');
        }

        // Exact money match for a claimed success, FAIL CLOSED:
        // amount, currency AND reference must all be present and
        // match the payment we created. A missing field is not a
        // pass. A mismatch is ambiguous, not a failure: stay pending
        // for reconciliation rather than completing or failing.
        if ($status === 'success') {
            $data = \App\Features\Checkout\Services\GatewayVerification::data($response);
            $amountMajor = isset($data['amount']) && is_numeric($data['amount'])
                ? ($gateway === PaymentGateway::PAYSTACK ? ((float) $data['amount']) / 100 : (float) $data['amount'])
                : null;
            $reference = $data['reference'] ?? $data['tx_ref'] ?? null;
            $expectedReference = $payment->gateway_reference ?? $payment->payment_intent_id;
            $mismatch = $amountMajor === null
                || (int) round($amountMajor * 100) !== (int) round(((float) $payment->amount) * 100)
                || ! isset($data['currency'])
                || strtoupper((string) $data['currency']) !== strtoupper((string) $payment->currency)
                || $reference === null
                || (string) $reference !== (string) $expectedReference;
            if ($mismatch) {
                Log::error('Saved method charge verification mismatch', [
                    'payment_id' => $payment->id, 'gateway' => $gateway->value,
                ]);
                $payment->update(['status' => 'pending', 'last_error' => 'verification_mismatch']);

                return $this->result($payment->fresh(), message: 'Payment is being confirmed. Please do not retry yet.');
            }
        }

        try {
            // Autocommit conditional claim, no DB::transaction +
            // lockForUpdate (aborts SQLSTATE 25P02 on the Neon
            // pooler). Exactly-once comes from the claim UPDATE:
            // it only lands while the payment is not already
            // success/refund-held, so a concurrent duplicate
            // finalize loses and replays idempotently. Order
            // completion is its own conditional UPDATE and
            // fulfilment is shortfall-only/healing, so a crash
            // between steps converges on replay/reconciliation
            // instead of rolling a paid charge back to pending.
            \App\Support\AbortedConnectionGuard::clear('saved_method_charge.finalize', (string) $user->id);
            $lockedPayment = Payment::whereKey($payment->id)->first() ?? $payment;
            $lockedStatus = $lockedPayment->status?->value ?? (string) $lockedPayment->status;
            if (in_array($lockedStatus, ['success', 'refund_pending', 'refunded', 'partially_refunded', 'charged_back'], true)) {
                throw new \RuntimeException('payment_state_changed');
            }

            $order = $lockedPayment->order_id
                ? Order::whereKey($lockedPayment->order_id)->first()
                : null;

            // Audit #102/#104: event cancelled/deleted/unpublished
            // since checkout -- refund via the catch below instead
            // of completing the order and issuing tickets.
            if ($order && $status === 'success' && $order->status !== 'completed'
                && ! \App\Features\Payment\Support\EventCompletionGate::eventIsSaleable($order->event_id)) {
                throw new \RuntimeException('event_no_longer_available');
            }

            $reReserved = false;
            if ($order && $status === 'success'
                && in_array($order->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                // Late success: re-reserve or refund. Both services
                // are autocommit conditional UPDATEs with their own
                // compensation; if pricing fails after inventory
                // succeeded, release inventory before the catch
                // below issues the exactly-once refund.
                $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
                $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
                if (! $inventory->reReserveOrder($order)) {
                    throw new \RuntimeException('inventory_no_longer_available');
                }
                $reReserved = true;
                if (! $pricing->reReserveOrder($order)) {
                    $inventory->releaseOrder($order);
                    throw new \RuntimeException('inventory_no_longer_available');
                }
            }

            $claimed = Payment::whereKey($lockedPayment->id)
                ->whereNotIn('status', ['success', 'refund_pending', 'refunded', 'partially_refunded', 'charged_back'])
                ->update([
                    'status' => match ($status) {
                        'success' => 'success',
                        'failed' => 'failed',
                        default => 'pending',
                    },
                    'action_type' => $status === 'requires_action' ? ($action['type'] ?? 'pending') : null,
                    'gateway_transaction_id' => (string) (data_get($response, 'data.id') ?? data_get($response, 'data.transaction_id') ?? $lockedPayment->gateway_transaction_id ?? '') ?: null,
                    'gateway_response' => json_encode(\App\Features\Payment\Support\GatewayResponseRedactor::redact($response)),
                    'paid_at' => $status === 'success' ? now() : $lockedPayment->paid_at,
                    'last_error' => $status === 'failed' ? $message : null,
                    'attempts' => max(1, (int) $lockedPayment->attempts),
                    'updated_at' => now(),
                ]);
            if ($claimed !== 1) {
                // Lost to a concurrent finalize or a refund claim.
                // Only compensate the re-reservation when a refund
                // won (a success winner needs the reservation).
                $freshStatus = Payment::whereKey($lockedPayment->id)->value('status');
                $freshStatus = $freshStatus instanceof \BackedEnum ? $freshStatus->value : (string) $freshStatus;
                if ($reReserved && $order
                    && in_array($freshStatus, ['refund_pending', 'refunded', 'partially_refunded', 'charged_back'], true)) {
                    app(\App\Features\Checkout\Services\TierInventoryReservationService::class)->releaseOrder($order);
                    app(\App\Features\Pricing\Services\EffectivePricingService::class)->releaseOrder($order);
                }
                throw new \RuntimeException('payment_state_changed');
            }
            $lockedPayment = $lockedPayment->fresh() ?? $lockedPayment;

            if ($order && $status === 'success') {
                $completed = Order::whereKey($order->id)
                    ->whereNotIn('status', ['completed', 'refunded', 'chargeback', 'partially_refunded'])
                    ->update(['status' => 'completed', 'updated_at' => now()]);
                try {
                    if ($completed === 1) {
                        app(OrderFulfilmentService::class)->fulfil($order->fresh());
                    } else {
                        app(OrderFulfilmentService::class)->healIfNeeded($order->fresh() ?? $order);
                    }
                } catch (\Throwable $e) {
                    // Money is taken and the order is completed;
                    // fulfilment is shortfall-only and heals on
                    // webhook/reconciliation. Never 500 a paid
                    // charge back into a retry that could re-charge.
                    Log::error('Saved method charge fulfilment failed; will heal', [
                        'order_id' => $order->id, 'payment_id' => $lockedPayment->id,
                        'error' => $e->getMessage(),
                    ]);
                }
            } elseif ($order && $status === 'failed') {
                Order::whereKey($order->id)
                    ->where('status', 'pending')
                    ->whereDoesntHave('payments', fn ($q) => $q->where('status', 'success'))
                    ->update(['status' => 'failed', 'updated_at' => now()]);
            }

            // Method bookkeeping last and best-effort: it must
            // never strand a claimed payment/order behind a 500.
            if ($method) {
                try {
                    $method->forceFill(['last_used_at' => now()])->saveQuietly();
                    if ($status === 'failed') {
                        $this->applyFailureTransition($method, $message);
                    }
                } catch (\Throwable $e) {
                    Log::warning('Saved method charge bookkeeping failed', [
                        'payment_id' => $lockedPayment->id, 'error' => $e->getMessage(),
                    ]);
                }
                $this->audit($user, $method, $lockedPayment, $status);
            }
        } catch (\RuntimeException $e) {
            if ($e->getMessage() === 'payment_state_changed') {
                return $this->result($payment->fresh(), idempotent: true,
                    message: 'A refund is in progress for this payment.');
            }
            if (! in_array($e->getMessage(), ['inventory_no_longer_available', 'event_no_longer_available'], true)) {
                throw $e;
            }
            // Money taken, tickets gone: refund through the
            // exactly-once late-payment protocol (intent persisted
            // before the call, reconcile on retry) instead of a
            // "manual refund required" log line. On refund failure
            // the payment stays refund_pending for reconciliation.
            $order = $payment->order_id ? Order::find($payment->order_id) : null;
            Log::error('Saved method charge: late payment inventory exhausted, auto-refunding', [
                'order_id' => $order?->id, 'payment_id' => $payment->id,
            ]);
            try {
                app(\App\Services\PaymentGatewayService::class)->refundLatePayment(
                    $order,
                    $payment->fresh() ?? $payment,
                    $gateway->value,
                    (string) (data_get($response, 'data.id')
                        ?? data_get($response, 'data.transaction_id')
                        ?? $payment->gateway_transaction_id
                        ?? ($gateway === PaymentGateway::PAYSTACK
                            ? ($payment->gateway_reference ?? '')
                            : '')),
                    (float) $payment->amount,
                    $e->getMessage() === 'event_no_longer_available'
                        ? 'Event cancelled or removed before payment completed - automatic full refund'
                        : 'Order expired before payment completed - automatic full refund',
                    $response,
                );
            } catch (\Throwable $refundError) {
                Log::error('Saved method charge: late-payment auto-refund failed; refund_pending for reconciliation', [
                    'payment_id' => $payment->id, 'error' => $refundError->getMessage(),
                ]);
            }

            return $this->result($payment->fresh(),
                message: $e->getMessage() === 'event_no_longer_available'
                    ? 'Payment received but this event is no longer available; a refund will be processed.'
                    : 'Payment received but tickets sold out; a refund will be processed.');
        }

        return $this->result($payment->fresh(), action: $action, message: $message, statusOverride: $status);
    }

    private function findExisting(User $user, string $reference, ?string $idempotencyKey): ?Payment
    {
        // Scoped to the owner: another user's idempotency key must never
        // return (or leak) their payment.
        return Payment::where('user_id', $user->id)
            ->where(fn ($q) => $q->where('payment_intent_id', $reference)
                ->when($idempotencyKey, fn ($q) => $q->orWhere('idempotency_key', $idempotencyKey)))
            ->first();
    }

    /** @return array{0: string, 1: ?array, 2: ?string} */
    private function interpret(PaymentGateway $gateway, array $response): array
    {
        $message = $response['message'] ?? data_get($response, 'data.gateway_response');

        // Top-level gateway rejection (Paystack status:false,
        // Flutterwave status:"error") is a FAILED charge — e.g. an
        // invalid/revoked authorization — not a pending one. Mapping
        // it to pending stranded declined charges forever.
        $top = $response['status'] ?? null;
        if ($top === false || (is_string($top) && in_array(strtolower($top), ['error', 'failed', 'false'], true))) {
            return ['failed', null, $message ?? 'Charge failed'];
        }

        if ($gateway === PaymentGateway::PAYSTACK) {
            $raw = (string) data_get($response, 'data.status', '');
            return match (true) {
                $raw === 'success' => ['success', null, $message],
                in_array($raw, ['send_otp', 'send_pin', 'send_phone', 'send_birthday', 'open_url'], true) => [
                    'requires_action',
                    ['type' => $raw, 'url' => data_get($response, 'data.url')],
                    $message,
                ],
                $raw === 'pending' => ['pending', null, $message],
                in_array($raw, ['failed', 'declined', 'abandoned'], true) => ['failed', null, $message ?? 'Charge failed'],
                // Unknown/intermediate status: stay pending for
                // reconciliation, never fail a possibly-paid charge.
                default => ['pending', null, $message],
            };
        }

        $raw = (string) data_get($response, 'data.status', '');
        return match (true) {
            in_array($raw, ['successful', 'completed'], true) => ['success', null, $message],
            $raw === 'pending' => [
                'requires_action',
                ['type' => 'pending', 'processor_response' => data_get($response, 'data.processor_response')],
                $message,
            ],
            in_array($raw, ['failed', 'declined', 'cancelled', 'canceled'], true) => ['failed', null, $message ?? data_get($response, 'data.processor_response') ?? 'Charge failed'],
            default => ['pending', null, $message],
        };
    }

    private function applyFailureTransition(PaymentMethod $method, ?string $message): void
    {
        $text = strtolower((string) $message);
        $status = match (true) {
            str_contains($text, 'expired') => PaymentMethodStatus::EXPIRED,
            str_contains($text, 'invalid authorization'), str_contains($text, 'revoked'),
            str_contains($text, 'invalid token'), str_contains($text, 'token') && str_contains($text, 'invalid')
                => PaymentMethodStatus::REVOKED,
            default => null,
        };
        if ($status) {
            $method->forceFill(['status' => $status])->saveQuietly();
        }
    }

    private function sanitize(array $response): array
    {
        return \App\Features\Payment\Support\GatewayResponseRedactor::redact($response);
    }

    private function audit(User $user, PaymentMethod $method, Payment $payment, string $status): void
    {
        try {
            AuditLog::create([
                'user_id' => $user->id,
                'action' => 'payment_method_charged',
                'target_type' => 'payment',
                'target_id' => $payment->id,
                'status' => $status === 'success' ? 'success' : 'failure',
                'compliance_classification' => 'internal',
                'retention_date' => now()->addYears(7),
                'metadata' => [
                    'payment_method_id' => $method->id,
                    'gateway' => $method->gateway->value,
                    'amount' => (string) $payment->amount,
                    'currency' => $payment->currency,
                    'charge_status' => $status,
                ],
            ]);
        } catch (\Throwable $e) {
            Log::warning('Saved method charge audit failed: ' . $e->getMessage());
        }
    }

    private function result(Payment $payment, ?array $action = null, ?string $message = null, bool $idempotent = false, ?string $statusOverride = null): array
    {
        $status = $statusOverride ?? match ($payment->status?->value ?? $payment->status) {
            'success' => 'success',
            'failed', 'cancelled', 'abandoned' => 'failed',
            // A refund in flight is not a customer action.
            'refund_pending' => 'pending',
            default => $payment->action_type ? 'requires_action' : 'pending',
        };
        $action ??= $status === 'requires_action'
            ? ['type' => $payment->action_type ?? 'pending', 'url' => data_get($payment->gateway_response, 'data.url')]
            : null;

        return [
            'status' => $status,
            'payment' => $payment,
            'requires_action' => $status === 'requires_action',
            'action' => $action,
            'message' => $message,
            'idempotent' => $idempotent,
        ];
    }
}
