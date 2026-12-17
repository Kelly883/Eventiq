<?php

namespace App\Console\Commands;

use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaymentMethodCaptureService;
use App\Features\Payment\Services\PaystackService;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Str;

/**
 * Sandbox smoke test for saved-method charging. Exercises, against
 * gateway TEST mode only:
 *   1. capture parsing from a verified test transaction (--verify-reference
 *      + --user-id; persists the captured method for that user), and/or
 *   2. charging a saved authorization/token (--authorization-code /
 *      --token, prompted secretly when omitted), including the
 *      requires-action submit step when the gateway demands OTP/PIN.
 *
 * Refuses to run in the production environment or with live keys, so it
 * can never move real money. Amount defaults to NGN 100.00.
 */
class SavedMethodSandboxSmoke extends Command
{
    protected $signature = 'payments:saved-method-smoke
                            {--gateway=paystack : paystack|flutterwave}
                            {--email= : Customer email for the test charge}
                            {--amount=10000 : Amount in minor units (kobo)}
                            {--authorization-code= : Paystack test authorization_code (prompted if omitted)}
                            {--token= : Flutterwave test card token (prompted if omitted)}
                            {--verify-reference= : Verify an existing test transaction and run capture for --user-id}
                            {--user-id= : User to capture the verified method for}';

    protected $description = 'Sandbox-only smoke test: saved-method capture, charge, and requires-action submit';

    public function handle(PaystackService $paystack, FlutterwaveService $flutterwave, PaymentMethodCaptureService $capture): int
    {
        if (app()->environment('production')) {
            $this->error('Refusing to run in the production environment.');

            return self::FAILURE;
        }

        $gateway = strtolower((string) $this->option('gateway'));
        if (! in_array($gateway, ['paystack', 'flutterwave'], true)) {
            $this->error('--gateway must be paystack or flutterwave.');

            return self::FAILURE;
        }

        $secret = (string) config("payment.gateways.{$gateway}.secret_key");
        if ($secret === '' || ! $this->isTestKey($gateway, $secret)) {
            $this->error("Refusing to run: {$gateway} secret key is missing or is not a TEST key.");

            return self::FAILURE;
        }

        // Step 1 (optional): capture from a verified test transaction.
        if ($reference = $this->option('verify-reference')) {
            $user = User::find($this->option('user-id'));
            if (! $user) {
                $this->error('--verify-reference requires a valid --user-id.');

                return self::FAILURE;
            }
            $data = $gateway === 'paystack'
                ? $paystack->verifyTransaction($reference)
                : $flutterwave->verifyByReference($reference);
            $method = $capture->capture($user, $gateway, ['data' => $data]);
            $this->info($method
                ? "Capture OK: payment method {$method->id} reusable=" . ($method->reusable ? 'yes' : 'no') . " last4={$method->last_four}"
                : 'Capture returned nothing (authorization not reusable or token absent).');
        }

        // Step 2: charge a saved authorization/token.
        $email = $this->option('email') ?: $this->ask('Customer email for the test charge');
        $amountMinor = (int) $this->option('amount');
        $reference = 'smoke_' . Str::uuid();

        if ($gateway === 'paystack') {
            $code = $this->option('authorization-code') ?: $this->secret('Paystack test authorization_code');
            $response = $paystack->chargeAuthorization($code, $email, $amountMinor, $reference);
            $this->report($response);

            $action = (string) data_get($response, 'data.status', '');
            if (in_array($action, ['send_otp', 'send_pin', 'send_phone', 'send_birthday'], true)) {
                $value = $this->secret("Gateway demands {$action}; enter the test value");
                $this->report($paystack->submitChargeAction($action, $reference, $value));
            }
        } else {
            $token = $this->option('token') ?: $this->secret('Flutterwave test card token');
            $response = $flutterwave->chargeToken(
                $token, $email, number_format($amountMinor / 100, 2, '.', ''), $reference
            );
            $this->report($response);

            if (data_get($response, 'data.status') === 'pending') {
                $this->info('Pending at Flutterwave; verifying by reference...');
                $data = $flutterwave->verifyByReference($reference);
                $this->info('Verify status: ' . (string) data_get($data, 'status', 'unknown'));
            }
        }

        $this->info("Smoke reference: {$reference}");

        return self::SUCCESS;
    }

    private function isTestKey(string $gateway, string $secret): bool
    {
        // Paystack test secrets are sk_test_*; Flutterwave test secrets
        // contain TEST (FLWSECK_TEST-...). Anything else is treated live.
        return $gateway === 'paystack'
            ? str_starts_with($secret, 'sk_test_')
            : str_contains(strtoupper($secret), 'TEST');
    }

    private function report(array $response): void
    {
        array_walk_recursive($response, function (&$value, $key) {
            if (is_string($key) && preg_match('/authorization_code|token|otp|pin/i', $key)) {
                $value = '[redacted]';
            }
        });
        $this->line(json_encode($response, JSON_PRETTY_PRINT));
    }
}
