<?php

namespace App\Services;

use App\Features\Fraud\Models\FraudEvent;
use Illuminate\Support\Facades\Log;

/**
 * Local, rules-based checkout fraud scoring (0-100, higher = riskier).
 *
 * One coherent scale shared with the admin fraud API
 * (FraudEvent::REVIEW_THRESHOLD / BLOCK_THRESHOLD): score -> risk_level
 * (low <40, medium 40-69, high 70-89, critical >=90) -> action
 * (approve / monitor=pending review / review=blocked). Signals are
 * weighted so no single weak flag auto-blocks a checkout; blocking
 * requires corroborating signals.
 *
 * SECURITY: $context comes from the caller (CheckoutController), which
 * populates user_id/email/ip/amount from trusted sources. This method
 * never reads $request directly.
 */
class FraudScorer
{
    public function score(array $context): array
    {
        $factors = [];
        $add = function (string $code, int $points) use (&$factors) {
            $factors[] = ['code' => $code, 'label' => FraudEvent::factorLabel($code), 'points' => $points];
        };

        $userId = $context['user_id'] ?? null;
        $amount = (float) ($context['amount'] ?? 0);

        // New account (< 24h): weak on its own.
        if ($userId) {
            $user = \App\Models\User::find($userId);
            if ($user && $user->created_at && $user->created_at->diffInHours(now()) < 24) {
                $add('new_user', 25);
            }
        }

        // Order value tiers.
        if ($amount > 500) {
            $add('high_value', 15);
        }
        if ($amount >= 100000) {
            $add('very_high_value', 10);
        }

        if ($userId) {
            $orders = \App\Features\Checkout\Models\Order::where('user_id', $userId)
                ->whereNull('deleted_at');

            // Velocity: > 3 orders in the last hour.
            if ((clone $orders)->where('created_at', '>', now()->subHour())->count() > 3) {
                $add('multiple_orders', 40);
            }

            // Card testing: repeated failed/pending attempts in an hour.
            if ((clone $orders)->where('created_at', '>', now()->subHour())
                ->whereIn('status', ['failed', 'pending'])->count() >= 5) {
                $add('card_testing_suspected', 30);
            }

            // IP differs from the user's most recent order.
            if (! empty($context['ip_address'])) {
                $lastOrder = (clone $orders)->orderBy('created_at', 'desc')->first();
                if ($lastOrder && $lastOrder->ip_address && $lastOrder->ip_address !== $context['ip_address']) {
                    $add('ip_change', 10);
                }
            }
        }

        // IP velocity across accounts: > 10 orders from this IP in 24h.
        if (! empty($context['ip_address'])) {
            $ipOrders = \App\Features\Checkout\Models\Order::where('ip_address', $context['ip_address'])
                ->whereNull('deleted_at')
                ->where('created_at', '>', now()->subDay())
                ->count();
            if ($ipOrders > 10) {
                $add('ip_limit_exceeded', 20);
            }
        }

        // Disposable email domains.
        if (! empty($context['email'])) {
            $email = strtolower($context['email']);
            foreach (['tempmail', 'throwaway', 'guerrillamail', '10minutemail'] as $domain) {
                if (str_contains($email, $domain)) {
                    $add('suspicious_email_domain', 20);
                    break;
                }
            }
        }

        $score = min(100, array_sum(array_column($factors, 'points')));
        $riskLevel = FraudEvent::riskLevelForScore($score);
        // Legacy action vocabulary kept for checkout callers:
        // approve (low) / monitor (medium, pending review) / review (blocked).
        $action = match (FraudEvent::decisionForScore($score)) {
            'block' => 'review',
            'review' => 'monitor',
            default => 'approve',
        };

        Log::info('FraudScorer: Scored transaction', [
            'user_id' => $userId,
            'score' => $score,
            'risk_level' => $riskLevel,
            'flags' => array_column($factors, 'code'),
        ]);

        return [
            'score' => $score,
            'risk_level' => $riskLevel,
            'flags' => array_column($factors, 'code'),
            'factors' => $factors,
            'action' => $action,
            'decision' => FraudEvent::decisionForScore($score),
            'status' => FraudEvent::statusForDecision(FraudEvent::decisionForScore($score)),
        ];
    }
}
