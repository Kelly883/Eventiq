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
        // Cardholder binding: when the gateway names the customer,
        // it must be this account — a card used once at checkout
        // must not become a chargeable instrument on another
        // account. Absent customer email (legacy payloads) is
        // allowed; mismatched is not.
        $customerEmail = data_get($verification, 'data.customer.email')
            ?? data_get($verification, 'customer.email');
        if (is_string($customerEmail) && $customerEmail !== ''
            && strcasecmp($customerEmail, (string) $user->email) !== 0) {
            Log::warning('PaymentMethodCapture skipped: gateway customer email mismatch', ['gateway' => $gateway]);

            return null;
        }
        try {
            $method = $gateway === PaymentGateway::PAYSTACK->value
                ? $this->capturePaystack($user, $verification, $orderId)
                : $this->captureFlutterwave($user, $verification, $orderId);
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

    private function capturePaystack(User $user, array $verification, ?string $orderId = null): ?PaymentMethod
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
        ], $orderId);
    }

    private function captureFlutterwave(User $user, array $verification, ?string $orderId = null): ?PaymentMethod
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
        ], $orderId);
    }

    private function upsert(User $user, PaymentGateway $gateway, string $identifier, array $attributes, ?string $orderId = null): ?PaymentMethod
    {
        // Autocommit, no DB::transaction + lockForUpdate (aborts
        // SQLSTATE 25P02 on the Neon pooler). The partial unique
        // index on (user, gateway, token) is the race arbiter:
        // a concurrent capture's row is adopted below. Capture is
        // best-effort by design and idempotent on replay.
        \App\Support\AbortedConnectionGuard::clear('payment_method.capture', (string) $user->id);
        try {
            $method = PaymentMethod::withTrashed()
                ->where('user_id', $user->id)
                ->where('gateway', $gateway->value)
                ->where('gateway_payment_method_id', $identifier)
                ->first();

            if ($method) {
                if ($method->trashed()) {
                    // Deleted means deleted for replays: webhook
                    // redelivery / reconciliation capture for an
                    // order created BEFORE the deletion must not
                    // resurrect the card. A NEW order (created
                    // after deletion) with save consent is fresh
                    // consent and may restore it.
                    $orderCreatedAt = $orderId
                        ? DB::table('orders')->where('id', $orderId)->value('created_at')
                        : null;
                    if (! $orderCreatedAt || ! $method->deleted_at
                        || \Illuminate\Support\Carbon::parse($orderCreatedAt)->lte($method->deleted_at)) {
                        return null;
                    }
                    // A restored former default must not collide
                    // with the partial one-default unique index:
                    // clear the flag BEFORE restore, not after.
                    if ($method->is_default && PaymentMethod::where('user_id', $user->id)
                        ->where('gateway', $gateway->value)->where('is_default', true)
                        ->whereKeyNot($method->id)->exists()) {
                        PaymentMethod::withTrashed()->whereKey($method->id)
                            ->update(['is_default' => false]);
                        $method->is_default = false;
                    }
                    // Audit #54/#55: atomic cap on restore (the old
                    // count-then-restore raced); capture is
                    // best-effort, so at the cap the card simply is
                    // not re-saved.
                    if (! $method->restoreWithinCap()) {
                        return null;
                    }
                }
                $method->fill(array_filter($attributes, fn ($v) => $v !== null));
                if ($method->is_default && PaymentMethod::where('user_id', $user->id)
                    ->where('gateway', $gateway->value)->where('is_default', true)
                    ->whereKeyNot($method->id)->exists()) {
                    $method->is_default = false;
                }
                $method->save();

                return $method;
            }

            // First saved method on a gateway becomes its default.
            // A concurrent first capture may claim default first;
            // the partial unique index then rejects this insert and
            // the catch below adopts the winner (retry heals ours
            // as a non-default fill on the next capture).
            // Audit #54/#55: createWithinCap enforces the cap in
            // the INSERT itself; null means the cap was reached
            // (adopt a concurrent identical capture if one landed).
            $method = PaymentMethod::createWithinCap(array_merge($attributes, [
                'user_id' => $user->id,
                'gateway' => $gateway,
                'gateway_payment_method_id' => $identifier,
                'is_default' => ! PaymentMethod::where('user_id', $user->id)
                    ->where('gateway', $gateway->value)->exists(),
            ]));
            if ($method === null) {
                return PaymentMethod::where('user_id', $user->id)
                    ->where('gateway', $gateway->value)
                    ->where('gateway_payment_method_id', $identifier)
                    ->first();
            }

            return $method;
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
