<?php

namespace App\Features\Payment\Controllers;

use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Services\SavedPaymentMethodChargeService;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;

/**
 * POST /api/user/payment-methods/charges/{paymentId}/submit-action
 *
 * Completes a saved-method charge the gateway paused for customer
 * action (Paystack OTP/PIN/phone/birthday, Flutterwave OTP validation
 * or pending poll). Owner-scoped, rate-limited; the submitted value is
 * forwarded to the gateway and never stored or logged.
 */
class SavedMethodChargeActionController extends Controller
{
    public function __invoke(Request $request, string $paymentId, SavedPaymentMethodChargeService $charges)
    {
        $validated = $request->validate([
            'action_type' => ['required', 'in:' . implode(',', SavedPaymentMethodChargeService::ACTION_TYPES)],
            // OTP/PIN/phone/birthday. Absent only for pending polls.
            'value' => ['nullable', 'string', 'max:32'],
        ]);

        $payment = Payment::where('user_id', $request->user()->id)
            ->whereKey($paymentId)
            ->first();
        if (! $payment) {
            return response()->json(['message' => 'Payment not found.'], 404);
        }

        $result = $charges->submitAction(
            $request->user(), $payment, $validated['action_type'], $validated['value'] ?? null
        );

        return response()->json([
            'order_id' => $payment->order_id,
            'payment_id' => $payment->id,
            'reference' => $payment->gateway_reference ?? $payment->payment_intent_id,
            'gateway' => $payment->gateway?->value ?? $payment->gateway,
            'charge_status' => $result['status'],
            'requires_action' => $result['requires_action'],
            'action' => $result['action'],
            'message' => $result['message'],
            'idempotent' => $result['idempotent'],
        ], $result['status'] === 'failed' ? 402 : 200);
    }
}
