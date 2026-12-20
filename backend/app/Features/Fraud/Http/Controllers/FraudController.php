<?php

namespace App\Features\Fraud\Http\Controllers;

use App\Features\Fraud\Http\Requests\FraudCheckRequest;
use App\Features\Fraud\Services\FraudDetectionService;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;

class FraudController extends Controller
{
    public function __construct(private FraudDetectionService $fraudDetection)
    {
    }

    /**
     * POST /api/fraud/detect - runs the full risk assessment
     * (Sift score + velocity + card testing + device + IP) for a transaction.
     */
    public function detect(FraudCheckRequest $request)
    {
        $result = $this->fraudDetection->detectFraudRisk($request->validated());

        return response()->json($result);
    }

    /**
     * GET /api/fraud/transactions/paystack/{reference} - verify status
     * server-side (never trust a client-reported "payment succeeded").
     */
    public function verifyPaystack(string $reference)
    {
        $data = $this->fraudDetection->verifyPaystackTransaction($reference);

        return response()->json($data);
    }

    /**
     * GET /api/fraud/transactions/flutterwave/{transactionId} - verify status
     * server-side.
     */
    public function verifyFlutterwave(string $transactionId)
    {
        $data = $this->fraudDetection->verifyFlutterwaveTransaction($transactionId);

        return response()->json($data);
    }

    /**
     * POST /api/fraud/velocity and PRD step 148
     * POST /api/fraud/velocity-check (admin only). Accepts snake_case
     * and the PRD camelCase vocabulary; returns both shapes. A
     * suspicious result is persisted as a pending fraud_event.
     */
    public function velocity(Request $request)
    {
        $validated = $request->validate([
            'user_id' => ['sometimes', 'uuid'],
            'userId' => ['sometimes', 'uuid'],
            'event_id' => ['nullable', 'integer'],
            'eventId' => ['nullable', 'integer'],
            'amount' => ['required', 'numeric', 'min:0'],
            'payment_method_id' => ['nullable', 'uuid'],
            'paymentMethodId' => ['nullable', 'uuid'],
        ]);
        $userId = $validated['user_id'] ?? $validated['userId'] ?? null;
        if (! $userId) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'user_id' => 'The user_id field is required.',
            ]);
        }
        $paymentMethodId = $validated['payment_method_id'] ?? $validated['paymentMethodId'] ?? null;

        $base = $this->fraudDetection->checkVelocity($userId, (float) $validated['amount']);

        $orders24h = \App\Features\Checkout\Models\Order::where('user_id', $userId)
            ->whereNull('deleted_at')->where('created_at', '>=', now()->subDay());
        $count24h = (clone $orders24h)->count();
        $spend24h = (float) (clone $orders24h)
            ->whereIn('status', ['completed', 'partially_refunded'])->sum('total_amount');
        $count1h = (int) ($base['count_1h'] ?? 0);

        $pmVelocity = null;
        $pmUsers = 0;
        if ($paymentMethodId) {
            $pm = \App\Features\Checkout\Models\Payment::where('payment_method_id', $paymentMethodId)
                ->where('created_at', '>=', now()->subDay());
            $pmUsers = (clone $pm)->distinct()->count('user_id');
            $pmVelocity = [
                'payments_24h' => (clone $pm)->count(),
                'distinct_users_24h' => $pmUsers,
                'card_testing_suspected' => $pmUsers >= 5,
            ];
        }

        // PRD thresholds: >10 orders/24h, >5000 spend/24h, >3 orders/1h,
        // 5+ users on one payment method (card testing).
        $score = min(100,
            ($count24h > 10 ? 35 : 0)
            + ($spend24h > 5000 ? 25 : 0)
            + ($count1h > 3 ? 35 : 0)
            + ($pmUsers >= 5 ? 40 : 0));
        $isSuspicious = $score >= \App\Features\Fraud\Models\FraudEvent::REVIEW_THRESHOLD
            || ($base['exceeded'] ?? false);
        $metrics = [
            'orders_24h' => $count24h,
            'orders_1h' => $count1h,
            'total_spend_24h' => round($spend24h, 2),
            'average_order_value_24h' => $count24h > 0 ? round($spend24h / $count24h, 2) : 0.0,
        ];

        if ($isSuspicious && \App\Models\User::whereKey($userId)->exists()) {
            \App\Features\Fraud\Models\FraudEvent::create([
                'user_id' => $userId,
                'event_id' => $validated['event_id'] ?? $validated['eventId'] ?? null,
                'fraud_type' => 'velocity_check',
                'risk_score' => max($score, \App\Features\Fraud\Models\FraudEvent::REVIEW_THRESHOLD),
                'risk_level' => \App\Features\Fraud\Models\FraudEvent::riskLevelForScore(max($score, 40)),
                'detection_method' => 'velocity',
                'fraud_factors' => [['code' => 'velocity_exceeded', 'label' => 'Velocity exceeded', 'points' => $score]],
                'status' => 'pending',
                'amount' => (float) $validated['amount'],
                'velocity_metrics' => $metrics,
                'source' => 'fraud_api',
                'detected_at' => now(),
            ]);
        }

        return response()->json(array_merge($base, [
            'velocityRiskScore' => $score,
            'velocity_risk_score' => $score,
            'riskLevel' => \App\Features\Fraud\Models\FraudEvent::riskLevelForScore($score),
            'velocityMetrics' => $metrics,
            'velocity_metrics' => $metrics,
            'paymentMethodVelocity' => $pmVelocity,
            'payment_method_velocity' => $pmVelocity,
            'isSuspicious' => $isSuspicious,
            'is_suspicious' => $isSuspicious,
        ]));
    }

    /**
     * POST /api/fraud/duplicate-tickets and PRD step 148
     * POST /api/fraud/detect-duplicate-tickets (admin only). Exact
     * QR-payload match within the tier; matching ticket ids/owners are
     * returned, never the QR payload itself. A duplicate is persisted
     * as a pending fraud_event.
     */
    public function duplicateTickets(Request $request)
    {
        $validated = $request->validate([
            'ticket_tier_id' => ['sometimes', 'integer'],
            'ticketTierId' => ['sometimes', 'integer'],
            'event_id' => ['nullable', 'integer'],
            'eventId' => ['nullable', 'integer'],
            'qr_code_data' => ['sometimes', 'string', 'max:4096'],
            'qrCodeData' => ['sometimes', 'string', 'max:4096'],
            'user_id' => ['nullable', 'uuid'],
            'userId' => ['nullable', 'uuid'],
        ]);
        $tierId = $validated['ticket_tier_id'] ?? $validated['ticketTierId'] ?? null;
        $qr = $validated['qr_code_data'] ?? $validated['qrCodeData'] ?? null;
        if (! $tierId || ! $qr) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'ticket_tier_id' => 'ticket_tier_id and qr_code_data are required.',
            ]);
        }

        $base = $this->fraudDetection->detectDuplicateTickets((int) $tierId, $qr);
        $matches = \App\Features\Checkout\Models\Ticket::where('ticket_tier_id', $tierId)
            ->where('qr_code_data', $qr)->where('status', 'valid')
            ->when($validated['event_id'] ?? $validated['eventId'] ?? null,
                fn ($q, $e) => $q->where('event_id', $e))
            ->limit(50)
            ->get(['id', 'ticket_id', 'user_id', 'event_id', 'ticket_tier_id', 'status']);
        $isDuplicate = $matches->count() > 1;
        $distinctUsers = $matches->pluck('user_id')->unique()->count();
        $score = $isDuplicate ? ($distinctUsers > 1 ? 90 : 60) : 0;

        if ($isDuplicate) {
            \App\Features\Fraud\Models\FraudEvent::create([
                'user_id' => $validated['user_id'] ?? $validated['userId'] ?? $matches->first()->user_id,
                'ticket_id' => $matches->first()->id,
                'event_id' => $matches->first()->event_id,
                'fraud_type' => 'duplicate_ticket',
                'risk_score' => $score,
                'risk_level' => \App\Features\Fraud\Models\FraudEvent::riskLevelForScore($score),
                'detection_method' => 'duplicate_qr',
                'fraud_factors' => [['code' => 'duplicate_ticket_detected', 'label' => 'Duplicate ticket detected', 'points' => $score]],
                'status' => 'pending',
                'source' => 'fraud_api',
                'detected_at' => now(),
            ]);
        }

        return response()->json(array_merge($base, [
            'isDuplicate' => $isDuplicate,
            'is_duplicate' => $isDuplicate,
            'matchingTickets' => $matches,
            'matching_tickets' => $matches,
            'riskScore' => $score,
            'risk_score' => $score,
            'riskLevel' => \App\Features\Fraud\Models\FraudEvent::riskLevelForScore($score),
        ]));
    }

    /**
     * POST /api/fraud/device - validates device fingerprint
     */
    public function deviceFingerprint(Request $request)
    {
        $validated = $request->validate([
            'device_id' => ['required', 'string'],
        ]);

        return response()->json(
            $this->fraudDetection->checkDeviceFingerprint($validated['device_id'])
        );
    }

    /**
     * POST /api/fraud/ip - checks IP address reputation
     */
    public function ipReputation(Request $request)
    {
        $validated = $request->validate([
            'ip' => ['required', 'string'],
        ]);

        return response()->json(
            $this->fraudDetection->checkIpReputation($validated['ip'])
        );
    }

    /**
     * GET /api/fraud/event/{id} - retrieves event/transaction details
     */
    public function eventDetails(string $id, Request $request)
    {
        return response()->json(
            $this->fraudDetection->getTransactionDetails($id, $request->get('provider'))
        );
    }
}
