<?php

namespace App\Features\Payment\Services;

use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentMethodStatus;
use App\Features\Payment\Enums\PaymentMethodType;
use App\Features\Payment\Models\PaymentMethod;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Upserts a saved PaymentMethod from a successful gateway verification,
 * only when the user consented (orders.save_payment_method) and the
 * gateway says the authorization/token is reusable. The chargeable
 * secret goes to authorization_token (encrypted); the public identifier
 * is the gateway signature or a hash, never the secret itself.
 */
class PaymentMethodCaptureService
{
    public function capture(User $user, string $gateway, array $verification, ?string $orderId = null): ?PaymentMethod
    {
        try {
            $method = $gateway === PaymentGateway::PAYSTACK->value
                ? $this->capturePaystack($user, $verification)
                : $this->captureFlutterwave($user, $verification);
            // PRD 270: stamp the order so its payload can honestly
            // report payment_method_saved (consent alone is not proof
            // capture succeeded — it is best-effort by design).
            if ($method && $orderId && Schema::hasColumn('orders', 'captured_payment_method_id')) {
                DB::table('orders')->where('id', $orderId)
                    ->update(['captured_payment_method_id' => $method->id]);
            }

            return $method;
        } catch (\Throwable $e) {
            // Capture must never break fulfilment of a paid order.
            Log::warning('PaymentMethodCapture failed', ['gateway' => $gateway, 'error' => $e->getMessage()]);

            return null;
        }
    }

    private function capturePaystack(User $user, array $verification): ?PaymentMethod
    {
        $data = $verification['data'] ?? $verification;
        $auth = $data['authorization'] ?? null;
        if (! is_array($auth) || empty($auth['authorization_code']) || empty($auth['reusable'])) {
            return null;
        }

        $identifier = $auth['signature'] ?? hash('sha256', $auth['authorization_code']);

        return $this->upsert($user, PaymentGateway::PAYSTACK, $identifier, [
            'authorization_token' => $auth['authorization_code'],
            'reusable' => true,
            'status' => PaymentMethodStatus::ACTIVE,
            'type' => PaymentMethodType::CARD,
            'brand' => $auth['brand'] ?? $auth['card_type'] ?? null,
            'card_type' => $auth['card_type'] ?? null,
            'last_four' => $this->lastFour($auth['last4'] ?? null),
            'bin' => $auth['bin'] ?? null,
            'exp_month' => isset($auth['exp_month']) ? (int) $auth['exp_month'] : null,
            'exp_year' => isset($auth['exp_year']) ? (int) $auth['exp_year'] : null,
            'bank_name' => $auth['bank'] ?? null,
            'account_name' => $auth['account_name'] ?? null,
            'country' => $auth['country_code'] ?? null,
            'currency' => $data['currency'] ?? null,
            'fingerprint' => $auth['signature'] ?? null,
            'paystack_customer_code' => $data['customer']['customer_code'] ?? null,
            'verification_status' => 'verified',
        ]);
    }

    private function captureFlutterwave(User $user, array $verification): ?PaymentMethod
    {
        $data = $verification['data'] ?? $verification;
        $card = $data['card'] ?? null;
        if (! is_array($card) || empty($card['token'])) {
            return null;
        }

        [$expMonth, $expYear] = $this->parseFlutterwaveExpiry($card['expiry'] ?? null);

        return $this->upsert($user, PaymentGateway::FLUTTERWAVE, hash('sha256', $card['token']), [
            'authorization_token' => $card['token'],
            'reusable' => true,
            'status' => PaymentMethodStatus::ACTIVE,
            'type' => PaymentMethodType::CARD,
            'brand' => $card['type'] ?? null,
            'card_type' => $card['type'] ?? null,
            'last_four' => $this->lastFour($card['last_4digits'] ?? null),
            'bin' => $card['first_6digits'] ?? null,
            'exp_month' => $expMonth,
            'exp_year' => $expYear,
            'bank_name' => $card['issuer'] ?? null,
            'country' => $card['country'] ?? null,
            'currency' => $data['currency'] ?? null,
            'flutterwave_customer_id' => isset($data['customer']['id']) ? (string) $data['customer']['id'] : null,
            'verification_status' => 'verified',
        ]);
    }

    private function upsert(User $user, PaymentGateway $gateway, string $identifier, array $attributes): PaymentMethod
    {
        try {
            return \Illuminate\Support\Facades\DB::transaction(function () use ($user, $gateway, $identifier, $attributes) {
                $method = PaymentMethod::withTrashed()
                    ->where('user_id', $user->id)
                    ->where('gateway', $gateway->value)
                    ->where('gateway_payment_method_id', $identifier)
                    ->lockForUpdate()
                    ->first();

                if ($method) {
                    if ($method->trashed()) {
                        $method->restore();
                    }
                    $method->fill(array_filter($attributes, fn ($v) => $v !== null));
                    // A restored former default must not collide with the
                    // partial one-default-per-gateway unique index.
                    if ($method->is_default && PaymentMethod::where('user_id', $user->id)
                        ->where('gateway', $gateway->value)->where('is_default', true)
                        ->whereKeyNot($method->id)->exists()) {
                        $method->is_default = false;
                    }
                    $method->save();

                    return $method;
                }

                $method = new PaymentMethod($attributes);
                $method->user_id = $user->id;
                $method->gateway = $gateway;
                $method->gateway_payment_method_id = $identifier;
                // First saved method on a gateway becomes its default.
                $method->is_default = ! PaymentMethod::where('user_id', $user->id)
                    ->where('gateway', $gateway->value)->exists();
                $method->save();

                return $method;
            });
        } catch (\Illuminate\Database\QueryException) {
            // Concurrent capture of the same authorization (webhook +
            // reconciliation) won the partial-unique race; return theirs.
            $winner = PaymentMethod::where('user_id', $user->id)
                ->where('gateway', $gateway->value)
                ->where('gateway_payment_method_id', $identifier)
                ->first();
            if ($winner) {
                return $winner;
            }
            throw new \RuntimeException('Payment method capture conflict');
        }
    }

    private function lastFour(?string $value): ?string
    {
        $digits = preg_replace('/\D/', '', (string) $value);

        return strlen($digits) >= 4 ? substr($digits, -4) : null;
    }

    /** Flutterwave expiry is "MM/YY". */
    private function parseFlutterwaveExpiry(?string $expiry): array
    {
        if (! $expiry || ! preg_match('#^(\d{1,2})/(\d{2,4})$#', trim($expiry), $m)) {
            return [null, null];
        }
        $year = (int) $m[2];

        return [(int) $m[1], $year < 100 ? 2000 + $year : $year];
    }
}
