<?php

namespace App\Features\Payment\Services;

use App\Features\Payment\Contracts\PaymentGatewayContract;
use App\Features\Payment\Support\BankCodes;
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

            Log::error('Flutterwave Initialization Failed: ' . 'status '.$response->status());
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
                ->timeout((int) config('payment.http_timeout', 10))
                ->get("{$this->baseUrl}/transactions/" . urlencode($transactionId) . "/verify");

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Flutterwave Verification Failed for ID ' . $transactionId . ': ' . 'status '.$response->status());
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
     * Process a Flutterwave refund. Flutterwave has no unique refund
     * reference, so the deterministic intent reference rides in
     * `comments` (echoed back as comment/comments on the refunds list)
     * for crash/retry reconciliation. No HTTP retry: a retried refund
     * can double-refund.
     */
    public function refund(string $transactionId, float $amount = null, string $reason = '', ?string $idempotencyReference = null)
    {
        try {
            $payload = [];
            if ($amount !== null) {
                $payload['amount'] = $amount;
            }
            $comments = trim(($idempotencyReference ?? '') . ' ' . $reason);
            if ($comments !== '') {
                $payload['comments'] = $comments;
            }

            $response = Http::withToken($this->secretKey)
                ->acceptJson()
                ->timeout((int) config('payment.refund_http_timeout', 30))
                ->post("{$this->baseUrl}/transactions/" . urlencode($transactionId) . "/refund", $payload);

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Flutterwave Refund Failed: ' . 'status '.$response->status());
            throw new \Exception('Failed to process Flutterwave refund: ' . ($response->json()['message'] ?? 'Unknown error'));
        } catch (\Exception $e) {
            Log::error('Flutterwave Refund Exception: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * GET /refunds?id={transactionId} — locate the refund created for a
     * deterministic intent reference (matched in comment/comments).
     * Returns null only when Flutterwave answers successfully with no
     * matching refund; throws otherwise so callers fail closed instead
     * of double-refunding.
     */
    public function findRefundByReference(string $transactionId, string $idempotencyReference): ?array
    {
        $response = Http::withToken($this->secretKey)
            ->acceptJson()
            ->timeout((int) config('payment.refund_http_timeout', 30))
            ->get("{$this->baseUrl}/refunds", ['id' => $transactionId]);

        if (! $response->successful()) {
            throw new \Exception('Failed to list Flutterwave refunds for reconciliation: '
                . ($response->json()['message'] ?? ('HTTP ' . $response->status())));
        }

        foreach ((array) ($response->json()['data'] ?? []) as $refund) {
            if (! is_array($refund)) {
                continue;
            }
            $comment = (string) ($refund['comment'] ?? $refund['comments'] ?? '');
            $refundTxId = (string) ($refund['transaction_id'] ?? $refund['tx_id'] ?? '');
            // Audit #98: exact-token match only (rfnd-1 must not
            // match a comment carrying rfnd-12 — the reference rides
            // as the first whitespace-delimited token, see refund())
            // and the refund must provably belong to this
            // transaction: an empty transaction_id is not a match.
            // Amount/status are compared by the caller's
            // adoptableGatewayRefund before adoption.
            $exactToken = $idempotencyReference !== ''
                && preg_match('/(?<!\\S)' . preg_quote($idempotencyReference, '/') . '(?!\\S)/', $comment) === 1;
            if ($exactToken && $refundTxId !== '' && $refundTxId === $transactionId) {
                return $refund;
            }
        }

        return null;
    }

    /**
     * Initiate a bank transfer (organizer payout) - a single-step call,
     * unlike Paystack's recipient-then-transfer flow.
     * Docs: https://developer.flutterwave.com/v3.0/reference/create-a-transfer
     */
    public function transfer(float $amount, array $bankDetails, string $narration, string $reference): array
    {
        $response = Http::withToken($this->secretKey)->acceptJson()->timeout((int) config('payment.http_timeout', 10))->post("{$this->baseUrl}/transfers", [
            'account_bank' => BankCodes::forGateway('flutterwave', (string) $bankDetails['bank_code']),
            'account_number' => $bankDetails['account_number'],
            'amount' => $amount,
            'currency' => config('payment.currency', 'NGN'),
            'narration' => $narration,
            'reference' => $reference,
        ]);

        if ($response->failed()) {
            Log::error('Flutterwave transfer failed: ' . 'status '.$response->status());
            throw new \Exception('Flutterwave transfer failed: ' . $this->gatewayErrorMessage($response));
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
                'account_bank' => BankCodes::forGateway('flutterwave', $bankCode),
            ]);
        if ($response->failed() || ! $response->json('data.account_name')) {
            throw new \RuntimeException('Flutterwave could not resolve this bank account: ' . $this->gatewayErrorMessage($response));
        }

        return ['account_name' => $response->json('data.account_name')];
    }

    public function checkTransferStatus(string $transferReference): array
    {
        $response = Http::withToken($this->secretKey)->acceptJson()->timeout((int) config('payment.http_timeout', 10))->get("{$this->baseUrl}/transfers/{$transferReference}");

        if ($response->failed()) {
            throw new \Exception('Failed to check Flutterwave transfer status: ' . $this->gatewayErrorMessage($response));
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

    /**
     * Audit #57: only the gateway 'message' field (plus status)
     * may be thrown/logged/persisted as a payout failure_reason --
     * never the raw body, which can echo recipient/account
     * details. Long digit runs (account numbers) are masked to
     * last4 and the message is length-capped.
     */
    private function gatewayErrorMessage($response): string
    {
        $message = $response->json('message');
        if (! is_string($message) || trim($message) === '') {
            return 'HTTP '.$response->status();
        }
        $message = preg_replace_callback('/\d[\d\s-]{5,}\d/', function ($m) {
            $digits = preg_replace('/\D/', '', $m[0]);

            return '***'.substr($digits, -4);
        }, trim($message)) ?? 'HTTP '.$response->status();

        return substr($message, 0, 300).' (HTTP '.$response->status().')';
    }
}
