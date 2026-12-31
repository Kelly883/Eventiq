<?php

namespace App\Features\Payment\Services;

use App\Features\Payment\Contracts\PaymentGatewayContract;
use App\Features\Payment\Support\BankCodes;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class PaystackService implements PaymentGatewayContract
{
    protected string $publicKey;
    protected string $secretKey;
    protected string $baseUrl;

    public function __construct(string $publicKey, string $secretKey, string $baseUrl = 'https://api.paystack.co')
    {
        $this->publicKey = $publicKey;
        $this->secretKey = $secretKey;
        $this->baseUrl = $baseUrl;
    }

    /**
     * Initialize a payment transaction on Paystack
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
                ->post("{$this->baseUrl}/transaction/initialize", [
                    'email' => $data['email'],
                    'amount' => \App\Features\Payouts\Support\Money::toMinor($data['amount']), // kobo; rejects sub-kobo
                    'reference' => $data['reference'] ?? null,
                    // Order currency, not the account default: a
                    // non-NGN order must initialize in its own
                    // currency or verification later mismatches.
                    'currency' => strtoupper((string) ($data['currency'] ?? 'NGN')),
                    'callback_url' => $data['callback_url'] ?? null,
                    'metadata' => $data['metadata'] ?? [],
                ]);

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Paystack Initialization Failed: ' . 'status '.$response->status());
            throw new \Exception('Failed to initialize Paystack transaction: ' . ($response->json()['message'] ?? 'Unknown error'));
        } catch (\Exception $e) {
            Log::error('Paystack Initialization Exception: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Verify a Paystack transaction by reference
     */
    public function verifyTransaction(string $reference)
    {
        try {
            $response = Http::withToken($this->secretKey)
                ->acceptJson()
                ->timeout((int) config('payment.http_timeout', 10))
                ->get("{$this->baseUrl}/transaction/verify/" . urlencode($reference));

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Paystack Verification Failed for ref ' . $reference . ': ' . 'status '.$response->status());
            throw new \Exception('Failed to verify Paystack transaction: ' . ($response->json()['message'] ?? 'Unknown error'));
        } catch (\Exception $e) {
            Log::error('Paystack Verification Exception: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * Charge a saved authorization (POST /transaction/charge_authorization).
     * Amount in minor units (kobo). No HTTP retry: a retried charge can
     * double-charge; idempotency is the caller's reference.
     * Returns the decoded body; never logs the authorization code.
     */
    public function chargeAuthorization(string $authorizationCode, string $email, int $amountMinor, string $reference, string $currency = 'NGN', array $metadata = []): array
    {
        $response = Http::withToken($this->secretKey)
            ->acceptJson()
            ->timeout((int) config('payment.http_timeout', 10))
            ->post("{$this->baseUrl}/transaction/charge_authorization", [
                'authorization_code' => $authorizationCode,
                'email' => $email,
                'amount' => $amountMinor,
                'reference' => $reference,
                'currency' => $currency,
                'metadata' => $metadata,
            ]);

        return $response->json() ?? ['status' => false, 'message' => 'Empty gateway response'];
    }

    /**
     * Complete a charge that returned send_otp / send_pin / send_phone /
     * send_birthday (POST /charge/submit_*). The submitted value is a
     * customer secret: never logged, no HTTP retry (a retry could burn
     * OTP attempts). Returns the decoded body like chargeAuthorization.
     */
    public function submitChargeAction(string $actionType, string $reference, string $value): array
    {
        $field = match ($actionType) {
            'send_otp' => 'otp',
            'send_pin' => 'pin',
            'send_phone' => 'phone',
            'send_birthday' => 'birthday',
            default => throw new \InvalidArgumentException("Unsupported Paystack charge action: {$actionType}"),
        };

        $response = Http::withToken($this->secretKey)
            ->acceptJson()
            ->timeout((int) config('payment.http_timeout', 10))
            ->post("{$this->baseUrl}/charge/submit_{$field}", [
                $field => $value,
                'reference' => $reference,
            ]);

        return $response->json() ?? ['status' => false, 'message' => 'Empty gateway response'];
    }

    /**
     * Process a refund. $idempotencyReference is sent as Paystack's
     * unique refund `reference` (8-64 chars: letters, digits, `_`, `-`),
     * so a retry after a crash cannot create a second refund for the
     * same intent. No HTTP retry: a retried refund can double-refund;
     * reconciliation (findRefundByReference) owns the retry path.
     */
    public function refund(string $transactionId, float $amount = null, string $reason = '', ?string $idempotencyReference = null)
    {
        try {
            $payload = [
                'transaction' => $transactionId,
                'merchant_note' => $reason,
                'customer_note' => $reason,
            ];

            if ($amount !== null) {
                $payload['amount'] = \App\Features\Payouts\Support\Money::toMinor($amount); // kobo
            }
            if ($idempotencyReference !== null && $idempotencyReference !== '') {
                $payload['reference'] = $idempotencyReference;
            }

            $response = Http::withToken($this->secretKey)
                ->acceptJson()
                ->timeout((int) config('payment.refund_http_timeout', 30))
                ->post("{$this->baseUrl}/refund", $payload);

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Paystack Refund Failed: ' . 'status '.$response->status());
            throw new \Exception('Failed to process Paystack refund: ' . ($response->json()['message'] ?? 'Unknown error'));
        } catch (\Exception $e) {
            Log::error('Paystack Refund Exception: ' . $e->getMessage());
            throw $e;
        }
    }

    /**
     * GET /refund?reference=... — locate the refund created for a
     * deterministic intent reference. Returns null only when Paystack
     * answers successfully with no matching refund; throws otherwise
     * so callers fail closed instead of double-refunding.
     */
    public function findRefundByReference(string $transactionId, string $idempotencyReference): ?array
    {
        $response = Http::withToken($this->secretKey)
            ->acceptJson()
            ->timeout((int) config('payment.refund_http_timeout', 30))
            ->get("{$this->baseUrl}/refund", [
                'reference' => $idempotencyReference,
                'perPage' => 10,
            ]);

        if (! $response->successful()) {
            throw new \Exception('Failed to list Paystack refunds for reconciliation: '
                . ($response->json()['message'] ?? ('HTTP ' . $response->status())));
        }

        foreach ((array) ($response->json()['data'] ?? []) as $refund) {
            if (is_array($refund) && (string) ($refund['reference'] ?? '') === $idempotencyReference) {
                return $refund;
            }
        }

        return null;
    }

    /**
     * Initiate a bank transfer (organizer payout). Paystack requires two
     * steps: create a transfer recipient, then initiate the transfer
     * against that recipient. Docs: https://paystack.com/docs/transfers/
     */
    public function transfer(float $amount, array $bankDetails, string $narration, string $reference): array
    {
        $recipientResponse = Http::withToken($this->secretKey)->acceptJson()->timeout((int) config('payment.http_timeout', 10))->post("{$this->baseUrl}/transferrecipient", [
            'type' => 'nuban',
            'name' => $bankDetails['account_name'] ?? 'Organizer',
            'account_number' => $bankDetails['account_number'],
            'bank_code' => BankCodes::forGateway('paystack', (string) $bankDetails['bank_code']),
            'currency' => config('payment.currency', 'NGN'),
        ]);

        if ($recipientResponse->failed()) {
            Log::error('Paystack transfer recipient creation failed: ' . $this->gatewayErrorMessage($recipientResponse));
            throw new \Exception('Paystack transfer recipient creation failed: ' . $this->gatewayErrorMessage($recipientResponse));
        }

        $recipientCode = $recipientResponse->json('data.recipient_code');

        $transferResponse = Http::withToken($this->secretKey)->acceptJson()->timeout((int) config('payment.http_timeout', 10))->post("{$this->baseUrl}/transfer", [
            'source' => 'balance',
            'amount' => \App\Features\Payouts\Support\Money::toMinor($amount), // kobo
            'recipient' => $recipientCode,
            'reason' => $narration,
            'reference' => $reference,
        ]);

        if ($transferResponse->failed()) {
            Log::error('Paystack transfer failed: ' . $this->gatewayErrorMessage($transferResponse));
            throw new \Exception('Paystack transfer failed: ' . $this->gatewayErrorMessage($transferResponse));
        }

        return $transferResponse->json('data');
    }

    public function resolveBankAccount(string $accountNumber, string $bankCode): array
    {
        if ($this->secretKey === '') {
            throw new \RuntimeException('Paystack is not configured.');
        }
        $response = Http::withToken($this->secretKey)->acceptJson()
            ->timeout((int) config('payment.http_timeout', 10))
            ->get("{$this->baseUrl}/bank/resolve", [
                'account_number' => $accountNumber,
                'bank_code' => BankCodes::forGateway('paystack', $bankCode),
            ]);
        if ($response->failed() || ! $response->json('data.account_name')) {
            throw new \RuntimeException('Paystack could not resolve this bank account: ' . $this->gatewayErrorMessage($response));
        }

        return ['account_name' => $response->json('data.account_name')];
    }

    public function checkTransferStatus(string $transferReference): array
    {
        $response = Http::withToken($this->secretKey)->acceptJson()->timeout((int) config('payment.http_timeout', 10))->get("{$this->baseUrl}/transfer/verify/{$transferReference}");

        if ($response->failed()) {
            throw new \Exception('Failed to check Paystack transfer status: ' . $this->gatewayErrorMessage($response));
        }

        return $response->json('data');
    }

    /**
     * Get customer details from Paystack
     */
    public function getCustomer(string $customerCodeOrEmail)
    {
        try {
            $response = Http::withToken($this->secretKey)
                ->acceptJson()
                ->timeout((int) config('payment.http_timeout', 10))
                ->get("{$this->baseUrl}/customer/" . urlencode($customerCodeOrEmail));

            if ($response->successful()) {
                return $response->json()['data'];
            }

            Log::error('Paystack Get Customer Failed: ' . 'status '.$response->status());
            return null;
        } catch (\Exception $e) {
            Log::error('Paystack Get Customer Exception: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Verify a Paystack webhook's signature.
     *
     * Paystack signs the raw request body with HMAC-SHA512 using your
     * secret key, sent in the `x-paystack-signature` header. Must be
     * computed against the raw (unparsed) body, not a re-encoded JSON
     * string, since key order / whitespace differences would break it.
     *
     * Docs: https://paystack.com/docs/payments/webhooks/#verify-event-origin
     */
    public function verifyWebhookSignature(string $rawPayload, string $signatureHeader): bool
    {
        if ($signatureHeader === '' || $this->secretKey === '') {
            return false;
        }

        $expected = hash_hmac('sha512', $rawPayload, $this->secretKey);

        return hash_equals($expected, $signatureHeader);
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
