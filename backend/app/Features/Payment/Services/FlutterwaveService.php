<?php

namespace App\Features\Payment\Services;

use App\Features\Payment\Contracts\PaymentGatewayContract;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class FlutterwaveService implements PaymentGatewayContract
{
    protected string $publicKey;
    protected string $secretKey;
    protected string $encryptionKey;
    protected string $baseUrl;
    protected string $webhookSecretHash;

    public function __construct(string $publicKey, string $secretKey, string $encryptionKey = '', string $baseUrl = 'https://api.flutterwave.com/v3', string $webhookSecretHash = '')
    {
        $this->publicKey = $publicKey;
        $this->secretKey = $secretKey;
        $this->encryptionKey = $encryptionKey;
        $this->baseUrl = $baseUrl;
        // Flutterwave lets you configure a dedicated "Secret Hash" in the
        // dashboard specifically for webhook verification, separate from
        // the API secret key. Fail closed when it is missing: reusing the
        // API secret key as the webhook secret weakens key isolation and
        // breaks silently on independent rotation.
        if ($webhookSecretHash === '') {
            Log::warning('FLUTTERWAVE_WEBHOOK_SECRET_HASH is not configured; webhook verification will reject all callbacks.');
        }
        $this->webhookSecretHash = $webhookSecretHash;
    }

    /**
     * Initialize a Flutterwave payment link / transaction
     */
    public function initializeTransaction(array $data)
    {
        try {
            $response = Http::withToken($this->secretKey)
                ->acceptJson()
                ->timeout((int) config('payment.http_timeout', 5))
                ->retry(
                    (int) config('payment.http_retry_attempts', 3),
                    fn (int $attempt) => (int) (config('payment.http_retry_base_delay_ms', 200) * (2 ** ($attempt - 1)))
                )
                ->post("{$this->baseUrl}/payments", [
                    'tx_ref' => $data['reference'] ?? uniqid('flw_'),
                    'amount' => \App\Features\Payouts\Support\Money::normalize(tap($data['amount'], fn ($a) => \App\Features\Payouts\Support\Money::assertKoboPrecision($a))),
                    'currency' => $data['currency'] ?? 'NGN',
                    'redirect_url' => $data['callback_url'] ?? null,
                    'customer' => [
                        'email' => $data['email'],
                        'name' => $data['name'] ?? 'Customer',
                        'phonenumber' => $data['phone'] ?? null,
                    ],
                    'customizations' => $data['customizations'] ?? [
                        'title' => config('app.name', 'EventIQ'),
                        'description' => 'Event Ticketing Payment',
                    ],
                    'meta' => $data['metadata'] ?? [],
                ]);

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Flutterwave Initialization Failed: ' . $response->body());
            throw new \Exception('Failed to initialize Flutterwave payment: ' . ($response->json()['message'] ?? 'Unknown error'));
        } catch (\Exception $e) {
            Log::error('Flutterwave Initialization Exception: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Verify a Flutterwave transaction by ID
     */
    public function verifyTransaction(string $transactionId)
    {
        try {
            $response = Http::withToken($this->secretKey)
                ->acceptJson()
                ->get("{$this->baseUrl}/transactions/" . urlencode($transactionId) . "/verify");

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Flutterwave Verification Failed for ID ' . $transactionId . ': ' . $response->body());
            throw new \Exception('Failed to verify Flutterwave transaction: ' . ($response->json()['message'] ?? 'Unknown error'));
        } catch (\Exception $e) {
            Log::error('Flutterwave Verification Exception: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Charge a saved card token (POST /tokenized-charges).
     * Amount in major units. No HTTP retry (double-charge risk);
     * idempotency is the caller's tx_ref. Never logs the token.
     */
    public function chargeToken(string $token, string $email, string $amountMajor, string $txRef, string $currency = 'NGN', array $meta = []): array
    {
        $response = Http::withToken($this->secretKey)
            ->acceptJson()
            ->timeout((int) config('payment.http_timeout', 10))
            ->post("{$this->baseUrl}/tokenized-charges", [
                'token' => $token,
                'email' => $email,
                'currency' => $currency,
                'amount' => $amountMajor,
                'tx_ref' => $txRef,
                'narration' => 'Eventiq saved payment method charge',
                'meta' => $meta,
            ]);

        return $response->json() ?? ['status' => 'error', 'message' => 'Empty gateway response'];
    }

    /**
     * Verify a transaction by our tx_ref (GET
     * /transactions/verify_by_reference). Saved-method charges only know
     * the tx_ref until the gateway assigns an id, so reconciliation and
     * pending-charge polling must use this, not verifyTransaction($id).
     */
    public function verifyByReference(string $txRef)
    {
        $response = Http::withToken($this->secretKey)
            ->acceptJson()
            ->timeout((int) config('payment.http_timeout', 10))
            ->get("{$this->baseUrl}/transactions/verify_by_reference", ['tx_ref' => $txRef]);

        if ($response->successful()) {
            return $response->json()['data'] ?? null;
        }

        throw new \Exception('Failed to verify Flutterwave transaction by reference: ' . ($response->json()['message'] ?? 'Unknown error'));
    }

    /**
     * Validate a charge awaiting OTP (POST /charges/{id}/validate).
     * Flutterwave tokenized charges usually resolve as pending/successful
     * without an OTP step; this covers issuers that demand one. The OTP
     * is never logged and the call is not retried.
     */
    public function validateCharge(string $chargeId, string $otp, ?string $flwRef = null): array
    {
        $response = Http::withToken($this->secretKey)
            ->acceptJson()
            ->timeout((int) config('payment.http_timeout', 10))
            ->post("{$this->baseUrl}/charges/" . urlencode($chargeId) . '/validate', array_filter([
                'otp' => $otp,
                'flw_ref' => $flwRef,
            ], fn ($v) => $v !== null));

        return $response->json() ?? ['status' => 'error', 'message' => 'Empty gateway response'];
    }

    /**
     * Process a Flutterwave refund
     */
    public function refund(string $transactionId, float $amount = null, string $reason = '')
    {
        try {
            $payload = [];
            if ($amount !== null) {
                $payload['amount'] = $amount;
            }

            $response = Http::withToken($this->secretKey)
                ->acceptJson()
                ->post("{$this->baseUrl}/transactions/" . urlencode($transactionId) . "/refund", $payload);

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Flutterwave Refund Failed: ' . $response->body());
            throw new \Exception('Failed to process Flutterwave refund: ' . ($response->json()['message'] ?? 'Unknown error'));
        } catch (\Exception $e) {
            Log::error('Flutterwave Refund Exception: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Initiate a bank transfer (organizer payout) - a single-step call,
     * unlike Paystack's recipient-then-transfer flow.
     * Docs: https://developer.flutterwave.com/v3.0/reference/create-a-transfer
     */
    public function transfer(float $amount, array $bankDetails, string $narration, string $reference): array
    {
        $response = Http::withToken($this->secretKey)->acceptJson()->post("{$this->baseUrl}/transfers", [
            'account_bank' => $bankDetails['bank_code'],
            'account_number' => $bankDetails['account_number'],
            'amount' => $amount,
            'currency' => config('payment.currency', 'NGN'),
            'narration' => $narration,
            'reference' => $reference,
        ]);

        if ($response->failed()) {
            Log::error('Flutterwave transfer failed: ' . $response->body());
            throw new \Exception('Flutterwave transfer failed: ' . $response->body());
        }

        return $response->json('data');
    }

    public function resolveBankAccount(string $accountNumber, string $bankCode): array
    {
        if ($this->secretKey === '') {
            throw new \RuntimeException('Flutterwave is not configured.');
        }
        $response = Http::withToken($this->secretKey)->acceptJson()
            ->timeout((int) config('payment.http_timeout', 10))
            ->post("{$this->baseUrl}/accounts/resolve", [
                'account_number' => $accountNumber,
                'account_bank' => $bankCode,
            ]);
        if ($response->failed() || ! $response->json('data.account_name')) {
            throw new \RuntimeException('Flutterwave could not resolve this bank account.');
        }

        return ['account_name' => $response->json('data.account_name')];
    }

    public function checkTransferStatus(string $transferReference): array
    {
        $response = Http::withToken($this->secretKey)->acceptJson()->get("{$this->baseUrl}/transfers/{$transferReference}");

        if ($response->failed()) {
            throw new \Exception('Failed to check Flutterwave transfer status: ' . $response->body());
        }

        return $response->json('data');
    }

    /**
     * Verify a Flutterwave webhook's `verif-hash` header against the
     * configured secret hash. Flutterwave uses a plain shared-secret
     * comparison here (not HMAC), per their webhook docs.
     */
    public function verifyWebhookSignature(string $signatureHeader): bool
    {
        if ($signatureHeader === '' || $this->webhookSecretHash === '') {
            return false;
        }

        return hash_equals($this->webhookSecretHash, $signatureHeader);
    }
}
