<?php

namespace App\Features\Fraud\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Fraud\Models\FraudEvent;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;

/**
 * Single entry point for fraud-related operations: Sift Science scoring,
 * Paystack/Flutterwave transaction verification, and internal rule-based checks
 * (velocity, duplicate tickets, card testing, device fingerprinting, IP reputation,
 * and max ticket limits).
 */
class FraudDetectionService
{
    public function __construct(
        private PaystackService $paystack,
        private FlutterwaveService $flutterwave,
    ) {
    }

    /**
     * Orchestrates a full fraud risk assessment for a transaction.
     *
     * @param array $transaction Expected keys: user_id, email, amount,
     *   reference (gateway transaction ref), provider ('paystack'|'flutterwave'),
     *   ip, session_id, device_id (optional), ticket_tier_id (optional), qr_code (optional), ticket_count (optional)
     */
    public function detectFraudRisk(array $transaction): array
    {
        // 1. Fetch transaction metadata from provider to get card BIN, Last4, and brand details securely
        $paymentDetails = [];
        $cardFingerprint = null;
        $reference = $transaction['reference'] ?? null;
        $provider = $transaction['provider'] ?? null;

        // Enrichment only when the gateway is actually configured —
        // otherwise this is a doomed network call on every detect.
        $gatewayConfigured = $provider && config("fraud.{$provider}.secret_key");
        if ($reference && $provider && $gatewayConfigured) {
            try {
                $details = $this->getTransactionDetails($reference, $provider);
                // verifyTransaction returns the gateway 'data' payload
                // directly; tolerate a wrapped shape too.
                $payload = $details['data'] ?? $details;
                if ($provider === 'paystack') {
                    $auth = $payload['authorization'] ?? [];
                    $paymentDetails = [
                        'bin' => $auth['bin'] ?? null,
                        'last4' => $auth['last4'] ?? null,
                        'brand' => $auth['brand'] ?? null,
                        'country' => $auth['country_code'] ?? null,
                    ];
                    $cardFingerprint = $auth['signature'] ?? null;
                } elseif ($provider === 'flutterwave') {
                    $card = $payload['card'] ?? [];
                    $paymentDetails = [
                        'bin' => $card['first_6digits'] ?? null,
                        'last4' => $card['last_4digits'] ?? null,
                        'brand' => $card['brand'] ?? null,
                        'country' => $card['country'] ?? null,
                    ];
                    $cardFingerprint = $card['token'] ?? null;
                }
            } catch (\Throwable $e) {
                Log::warning('FraudDetectionService: Could not retrieve provider metadata for enrichment: ' . $e->getMessage());
            }
        }

        // Add any card fingerprint to transaction array for down-stream checks
        if ($cardFingerprint) {
            $transaction['card_fingerprint'] = $cardFingerprint;
        }

        // 2. Perform assessments
        $siftScore = $this->reportToSift($transaction, $paymentDetails);
        $velocity = $this->checkVelocity($transaction['user_id'] ?? null, $transaction['amount'] ?? 0);
        $cardTesting = $this->detectCardTesting($transaction['user_id'] ?? null, $transaction['ip'] ?? null);
        $deviceCheck = $this->checkDeviceFingerprint($transaction['device_id'] ?? null);
        $ipCheck = $this->checkIpReputation($transaction['ip'] ?? null);

        // Check tickets per transaction limit
        $ticketCount = $transaction['ticket_count'] ?? 1;
        $maxTicketsLimit = config('fraud.thresholds.max_tickets_per_transaction', 10);
        $ticketLimitExceeded = $ticketCount > $maxTicketsLimit;

        // Check duplicate ticket if qr code is supplied. Canonical key is
        // qr_code_data (the tickets column); qr_code is a legacy alias.
        $qrCodeData = $transaction['qr_code_data'] ?? $transaction['qr_code'] ?? null;
        $duplicateTicket = false;
        if (!empty($transaction['ticket_tier_id']) && !empty($qrCodeData)) {
            $dupCheck = $this->detectDuplicateTickets((int)$transaction['ticket_tier_id'], $qrCodeData);
            $duplicateTicket = $dupCheck['duplicate'] ?? false;
        }

        // Meaningful local scoring first: weighted signals on the shared
        // scale (FraudEvent thresholds). Sift, when configured and
        // reporting, can only augment the local score — its absence must
        // never collapse a flagged transaction to score 0 / low, and no
        // single weak flag auto-blocks.
        $factorWeights = [
            'velocity_exceeded' => ($velocity['exceeded'] ?? false) ? 35 : 0,
            'card_testing_suspected' => ($cardTesting['suspected'] ?? false) ? 35 : 0,
            'device_limit_exceeded' => ($deviceCheck['suspected'] ?? false) ? 20 : 0,
            'ip_limit_exceeded' => ($ipCheck['suspected'] ?? false) ? 20 : 0,
            'max_tickets_limit_exceeded' => $ticketLimitExceeded ? 25 : 0,
            'duplicate_ticket_detected' => $duplicateTicket ? 45 : 0,
        ];

        $factors = [];
        foreach ($factorWeights as $code => $points) {
            if ($points > 0) {
                $factors[] = ['code' => $code, 'label' => FraudEvent::factorLabel($code), 'points' => $points];
            }
        }
        $flags = array_column($factors, 'code');

        $localScore = min(100, array_sum(array_column($factors, 'points')));
        $riskScore = $localScore;
        if (($siftScore['reported'] ?? false) && ($siftScore['score'] ?? 0) > $localScore) {
            $riskScore = min(100, (int) $siftScore['score']);
            $factors[] = ['code' => 'sift_risk', 'label' => FraudEvent::factorLabel('sift_risk'), 'points' => $riskScore - $localScore];
            $flags[] = 'sift_risk';
        }

        $decision = FraudEvent::decisionForScore($riskScore);
        $riskLevel = FraudEvent::riskLevelForScore($riskScore);

        $result = [
            'decision' => $decision,
            'status' => FraudEvent::statusForDecision($decision),
            'risk_score' => $riskScore,
            'risk_level' => $riskLevel,
            'flags' => $flags,
            'factors' => $factors,
            'sift' => $siftScore,
            'velocity' => $velocity,
            'card_testing' => $cardTesting,
            'device_check' => $deviceCheck,
            'ip_check' => $ipCheck,
            'ticket_limit' => [
                'count' => $ticketCount,
                'limit' => $maxTicketsLimit,
                'exceeded' => $ticketLimitExceeded,
            ],
            'duplicate_ticket' => $duplicateTicket,
        ];

        // Increment device/IP counters if approved or reviewing
        if ($decision !== 'block') {
            if (!empty($transaction['device_id'])) {
                $deviceKey = "device_tx_count_" . md5($transaction['device_id']);
                Cache::put($deviceKey, ((int)Cache::get($deviceKey, 0)) + 1, now()->addDay());
            }
            if (!empty($transaction['ip'])) {
                $ipKey = "ip_tx_count_" . md5($transaction['ip']);
                Cache::put($ipKey, ((int)Cache::get($ipKey, 0)) + 1, now()->addDay());
            }
        }

        // Persist every decision (approved denominator included),
        // fail-closed: a persistence failure throws instead of returning
        // an unrecorded decision.
        $result['fraud_event_id'] = $this->logFraudEvent(array_merge($transaction, [
            'result' => $result,
            'payment_details' => $paymentDetails,
        ]))->id;

        return $result;
    }

    /**
     * Validates a webhook payload signature using the appropriate provider.
     */
    public function validateWebhook(string $provider, string $payload, string $signature): bool
    {
        return match (strtolower($provider)) {
            'paystack' => $this->paystack->verifyWebhookSignature($payload, $signature),
            'flutterwave' => $this->flutterwave->verifyWebhookSignature($signature),
            default => false,
        };
    }

    /**
     * Checks if a device ID has exceeded the maximum transaction limit or is flagged.
     */
    public function checkDeviceFingerprint(?string $deviceId): array
    {
        if (! $deviceId) {
            return ['suspected' => false, 'reason' => 'No device ID provided', 'checked' => false];
        }

        $limit = config('fraud.thresholds.max_transactions_per_device', 5);
        $cacheKey = "device_tx_count_" . md5($deviceId);
        $count = (int) Cache::get($cacheKey, 0);

        if (Schema::hasTable('orders') && Schema::hasColumn('orders', 'device_id')) {
            $dbCount = Order::where('device_id', $deviceId)
                ->where('created_at', '>=', now()->subDay())
                ->count();
            $count = max($count, $dbCount);
        }

        return [
            'suspected' => $count >= $limit,
            'count' => $count,
            'limit' => $limit,
            'checked' => true,
        ];
    }

    /**
     * Checks if an IP address is suspicious or has exceeded transaction limits.
     */
    public function checkIpReputation(?string $ipAddress): array
    {
        if (! $ipAddress) {
            return ['suspected' => false, 'reason' => 'No IP address provided', 'checked' => false];
        }

        if (in_array($ipAddress, ['127.0.0.1', '::1'])) {
            return ['suspected' => false, 'reason' => 'Localhost IP', 'checked' => true];
        }

        $limit = config('fraud.thresholds.max_transactions_per_ip', 10);
        $cacheKey = "ip_tx_count_" . md5($ipAddress);
        $count = (int) Cache::get($cacheKey, 0);

        if (Schema::hasTable('orders') && Schema::hasColumn('orders', 'ip_address')) {
            $dbCount = Order::where('ip_address', $ipAddress)
                ->where('created_at', '>=', now()->subDay())
                ->count();
            $count = max($count, $dbCount);
        }

        return [
            'suspected' => $count >= $limit,
            'count' => $count,
            'limit' => $limit,
            'checked' => true,
        ];
    }

    /**
     * Verify a Paystack transaction actually succeeded.
     */
    public function verifyPaystackTransaction(string $reference): array
    {
        return $this->paystack->verifyTransaction($reference);
    }

    /**
     * Verify a Flutterwave transaction actually succeeded.
     */
    public function verifyFlutterwaveTransaction(string $transactionId): array
    {
        return $this->flutterwave->verifyTransaction($transactionId);
    }

    /**
     * Resolves transaction details depending on the payment provider.
     */
    public function getTransactionDetails(string $reference, ?string $provider = null): array
    {
        if ($provider) {
            return match (strtolower($provider)) {
                'paystack' => $this->verifyPaystackTransaction($reference),
                'flutterwave' => $this->verifyFlutterwaveTransaction($reference),
                default => throw new \InvalidArgumentException("Unknown payment provider: {$provider}"),
            };
        }

        // Heuristics: if starts with flw, FLW, or is numeric/long ID, try Flutterwave, else default to Paystack
        if (str_starts_with($reference, 'flw') || str_starts_with($reference, 'FLW')) {
            return $this->verifyFlutterwaveTransaction($reference);
        }

        try {
            return $this->verifyPaystackTransaction($reference);
        } catch (\Throwable $e) {
            try {
                return $this->verifyFlutterwaveTransaction($reference);
            } catch (\Throwable $ex) {
                throw new \RuntimeException("Could not resolve transaction details from either provider for ref: {$reference}");
            }
        }
    }

    /**
     * Flags a user exceeding the configured order-velocity thresholds.
     */
    public function checkVelocity(?string $userId, float $amount): array
    {
        if (! $userId || ! Schema::hasTable('orders') || ! Schema::hasColumn('orders', 'user_id')) {
            Log::warning('FraudDetectionService::checkVelocity skipped - orders table/columns not available yet.');

            return ['exceeded' => false, 'count_1h' => null, 'count_24h' => null, 'checked' => false];
        }

        $thresholds = config('fraud.thresholds');

        $count1h = Order::where('user_id', $userId)->whereNull('deleted_at')->where('created_at', '>=', now()->subHour())->count();
        $count24h = Order::where('user_id', $userId)->whereNull('deleted_at')->where('created_at', '>=', now()->subDay())->count();

        return [
            'exceeded' => $count1h > ($thresholds['velocity_limit_1h'] ?? 3) || $count24h > ($thresholds['velocity_limit_24h'] ?? 10),
            'count_1h' => $count1h,
            'count_24h' => $count24h,
            'checked' => true,
        ];
    }

    /**
     * Flags a QR code being issued to more than one ticket for the same tier.
     */
    public function detectDuplicateTickets(int $ticketTierId, string $qrCode): array
    {
        if (! Schema::hasTable('tickets') || ! Schema::hasColumn('tickets', 'qr_code_data')) {
            Log::warning('FraudDetectionService::detectDuplicateTickets skipped - tickets.qr_code column not available yet.');

            return ['duplicate' => false, 'matches' => null, 'checked' => false];
        }

        $matches = Ticket::where('ticket_tier_id', $ticketTierId)
            ->where('qr_code_data', $qrCode)
            ->where('status', 'valid')
            ->count();

        return ['duplicate' => $matches > 1, 'matches' => $matches, 'checked' => true];
    }

    /**
     * Flags a user with an unusually high number of distinct failed/attempted
     * transactions in a short window - a classic card-testing pattern.
     */
    public function detectCardTesting(?string $userId, ?string $ip = null): array
    {
        $threshold = config('fraud.thresholds.card_testing_threshold', 5);

        // Check if there is a payment attempts table
        if (Schema::hasTable('payment_attempts')) {
            $query = \DB::table('payment_attempts')
                ->where('created_at', '>=', now()->subHour());

            if ($userId) {
                $query->where('user_id', $userId);
            } elseif ($ip) {
                $query->where('ip_address', $ip);
            } else {
                return ['suspected' => false, 'checked' => false];
            }

            $attempts = $query->count();
            return [
                'suspected' => $attempts >= $threshold,
                'count_1h' => $attempts,
                'checked' => true,
            ];
        }

        // Fallback to checking orders table for pending/failed checkouts
        if (Schema::hasTable('orders') && Schema::hasColumn('orders', 'status')) {
            $query = Order::where('created_at', '>=', now()->subHour())
                ->whereIn('status', ['failed', 'pending']);

            if ($userId) {
                $query->where('user_id', $userId);
            } else {
                return ['suspected' => false, 'checked' => false];
            }

            $attempts = $query->count();
            return [
                'suspected' => $attempts >= $threshold,
                'count_1h' => $attempts,
                'checked' => true,
            ];
        }

        return ['suspected' => false, 'checked' => false];
    }

    /**
     * Persists the fraud event and returns it.
     *
     * Every decision is persisted — approved checks are the denominator
     * for flagged_rate. order_id/user_id are real UUIDs or null (never a
     * gateway reference or a fabricated id). Fail-closed: persistence
     * errors propagate to the caller; a decision is never returned
     * unrecorded.
     */
    public function logFraudEvent(array $event): FraudEvent
    {
        $result = $event['result'] ?? [];
        $decision = $result['decision'] ?? 'approve';
        $riskScore = (int) ($result['risk_score'] ?? 0);
        $flags = $result['flags'] ?? [];

        Log::info('Fraud event evaluated', [
            'user_id' => $event['user_id'] ?? null,
            'order_id' => $event['order_id'] ?? null,
            'reference' => $event['reference'] ?? null,
            'provider' => $event['provider'] ?? null,
            'decision' => $decision,
            'risk_score' => $riskScore,
            'flags' => $flags,
        ]);

        $fraudType = match (true) {
            in_array('duplicate_ticket_detected', $flags, true) => 'duplicate_ticket_attempt',
            in_array('card_testing_suspected', $flags, true) => 'card_testing',
            in_array('velocity_exceeded', $flags, true) => 'velocity_check_failed',
            in_array('device_limit_exceeded', $flags, true) => 'device_fingerprint_mismatch',
            in_array('ip_limit_exceeded', $flags, true) => 'geolocation_anomaly',
            default => 'payment_pattern_suspicious',
        };

        $factors = $result['factors'] ?? array_map(
            fn ($code) => ['code' => $code, 'label' => FraudEvent::factorLabel($code), 'points' => null],
            $flags
        );

        return FraudEvent::create([
            'order_id' => $event['order_id'] ?? null,
            'user_id' => $event['user_id'] ?? null,
            'user_email' => $event['email'] ?? null,
            'ticket_id' => $event['ticket_id'] ?? null,
            'event_id' => $event['event_id'] ?? null,
            'fraud_type' => $fraudType,
            'risk_score' => $riskScore,
            'risk_level' => FraudEvent::riskLevelForScore($riskScore),
            'detection_method' => 'rule_based',
            'fraud_factors' => $factors,
            'payment_details' => $event['payment_details'] ?? null,
            'velocity_metrics' => isset($result['velocity']) ? [
                'count_1h' => $result['velocity']['count_1h'] ?? null,
                'count_24h' => $result['velocity']['count_24h'] ?? null,
                'exceeded' => $result['velocity']['exceeded'] ?? false,
            ] : null,
            'device_info' => ($event['ip'] ?? null) || ($event['device_id'] ?? null) ? [
                'ip' => $event['ip'] ?? null,
                'device_id' => $event['device_id'] ?? null,
                'session_id' => $event['session_id'] ?? null,
            ] : null,
            'duplicate_ticket_info' => ($result['duplicate_ticket'] ?? false) ? ['duplicate' => true] : null,
            'status' => FraudEvent::statusForDecision($decision),
            'ip_address' => $event['ip'] ?? null,
            'session_id' => $event['session_id'] ?? null,
            'device_fingerprint' => $event['device_id'] ?? null,
            'card_fingerprint' => $event['card_fingerprint'] ?? null,
            'amount' => $event['amount'] ?? null,
            'currency' => $event['currency'] ?? null,
            'payment_gateway' => $event['provider'] ?? null,
            'payment_intent_id' => $event['reference'] ?? null,
            'source' => 'api',
            'automated_action_taken' => $decision,
            'detected_at' => now(),
        ]);
    }

    /**
     * Sends a transaction event to Sift's Events API and fetches the risk score.
     */
    public function reportToSift(array $transaction, array $paymentDetails = []): array
    {
        $apiKey = config('fraud.sift.api_key');
        $accountId = config('fraud.sift.account_id');

        if (! $apiKey) {
            Log::warning('FraudDetectionService::reportToSift skipped - SIFT_API_KEY not configured.');
            return ['score' => 0, 'reported' => false];
        }

        $baseUrl = rtrim(config('fraud.sift.api_base_url'), '/');

        try {
            $properties = [
                '$user_id' => (string) ($transaction['user_id'] ?? 'guest'),
                '$user_email' => $transaction['email'] ?? null,
                '$amount' => isset($transaction['amount']) ? (int) round($transaction['amount'] * 1_000_000) : null,
                '$currency_code' => $transaction['currency'] ?? config('payment.currency', 'NGN'),
                '$transaction_type' => '$sale',
                '$transaction_status' => '$success',
                '$ip' => $transaction['ip'] ?? null,
                '$session_id' => $transaction['session_id'] ?? null,
            ];

            if (! empty($paymentDetails)) {
                $paymentMethod = [
                    '$payment_type' => '$card',
                ];
                if (! empty($paymentDetails['bin'])) {
                    $paymentMethod['$card_bin'] = $paymentDetails['bin'];
                }
                if (! empty($paymentDetails['last4'])) {
                    $paymentMethod['$card_last4'] = $paymentDetails['last4'];
                }
                if (! empty($paymentDetails['brand'])) {
                    $paymentMethod['$card_brand'] = strtolower($paymentDetails['brand']);
                }
                if (! empty($paymentDetails['country'])) {
                    $paymentMethod['$card_country'] = strtoupper($paymentDetails['country']);
                }
                $properties['$payment_methods'] = [$paymentMethod];
            }

            // 1. Send the transaction event
            if (class_exists('SiftClient')) {
                $client = new \SiftClient([
                    'api_key' => $apiKey,
                    'account_id' => $accountId,
                ]);
                $response = $client->track('$transaction', $properties);
                if (! $response->isOk()) {
                    Log::error('Sift SDK track event failed: ' . $response->message);
                }
            } else {
                $eventResponse = $this->siftHttpClient()->asJson()->post("{$baseUrl}/events", array_merge([
                    '$type' => '$transaction',
                    '$api_key' => $apiKey,
                ], $properties));

                if ($eventResponse->failed()) {
                    Log::error('Sift HTTP event submission failed: ' . $eventResponse->body());
                    return ['score' => 0, 'reported' => false];
                }
            }

            // 2. Retrieve user score
            $userId = (string) ($transaction['user_id'] ?? 'guest');
            if (class_exists('SiftClient') && $accountId) {
                // Use official SDK if loaded
                $client = new \SiftClient([
                    'api_key' => $apiKey,
                    'account_id' => $accountId,
                ]);
                $scoreResponse = $client->score($userId, ['abuse_types' => ['payment_abuse']]);
                if ($scoreResponse->isOk()) {
                    $score = ($scoreResponse->body['scores']['payment_abuse']['score'] ?? 0) * 100;
                    return ['score' => (int) round($score), 'reported' => true];
                }
            }

            // Fallback HTTP score fetch
            if ($accountId) {
                $scoreResponse = $this->siftHttpClient()->get("{$baseUrl}/score/{$userId}", [
                    'api_key' => $apiKey,
                    'account_id' => $accountId,
                    'abuse_types' => 'payment_abuse',
                ]);

                if ($scoreResponse->successful()) {
                    $score = $scoreResponse->json('scores.payment_abuse.score', 0) * 100;
                    return ['score' => (int) round($score), 'reported' => true];
                }
            }

            return ['score' => 0, 'reported' => true];
        } catch (\Throwable $e) {
            Log::error('Sift integration exception: ' . $e->getMessage());
            return ['score' => 0, 'reported' => false, 'error' => true];
        }
    }

    private function siftHttpClient()
    {
        return Http::timeout((int) config('fraud.sift.http_timeout', 5))
            ->retry(
                (int) config('fraud.sift.http_retry_attempts', 3),
                fn (int $attempt) => (int) (config('fraud.sift.http_retry_base_delay_ms', 200) * (2 ** ($attempt - 1)))
            );
    }
}
