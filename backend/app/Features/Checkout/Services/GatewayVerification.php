<?php

namespace App\Features\Checkout\Services;

/**
 * Normalizes gateway verify-transaction responses and enforces the exact
 * money match every completion path (webhook, callback, webhook jobs,
 * reconciliation, saved-method finalize) must apply before an order may
 * complete: gateway, reference/tx_ref, amount to the minor unit, and
 * currency. No percentage tolerance — an underpayment is a mismatch.
 * A success response missing amount/currency/reference fails closed.
 *
 * Unknown/intermediate gateway statuses map to 'pending', never
 * 'failed': failing an order the gateway may still settle invites a
 * double charge on retry and releases inventory that was paid for.
 */
class GatewayVerification
{
    /** Unwrap {data: {...}} envelopes; services return the data object. */
    public static function data(array $verification): array
    {
        $data = $verification['data'] ?? null;

        return is_array($data) ? $data : $verification;
    }

    /** Map a raw gateway status to success|failed|abandoned|pending. */
    public static function status(string $gateway, array $verification): string
    {
        $raw = strtolower((string) (self::data($verification)['status'] ?? ''));

        return match ($gateway) {
            'flutterwave' => match ($raw) {
                'successful', 'completed', 'success' => 'success',
                'failed' => 'failed',
                'cancelled', 'canceled' => 'abandoned',
                default => 'pending',
            },
            default => match ($raw) { // paystack
                'success' => 'success',
                'failed', 'reversed' => 'failed',
                'abandoned' => 'abandoned',
                default => 'pending',
            },
        };
    }

    /** Amount in major units (Paystack reports minor units / kobo). */
    public static function amountMajor(string $gateway, array $verification): ?float
    {
        $raw = self::data($verification)['amount'] ?? null;
        if ($raw === null || ! is_numeric($raw)) {
            return null;
        }

        return $gateway === 'paystack' ? ((float) $raw) / 100 : (float) $raw;
    }

    public static function currency(array $verification): ?string
    {
        $currency = self::data($verification)['currency'] ?? null;

        return $currency ? strtoupper((string) $currency) : null;
    }

    public static function reference(string $gateway, array $verification): ?string
    {
        $data = self::data($verification);
        $reference = $gateway === 'flutterwave'
            ? ($data['tx_ref'] ?? $data['reference'] ?? null)
            : ($data['reference'] ?? $data['tx_ref'] ?? null);

        return $reference !== null && $reference !== '' ? (string) $reference : null;
    }

    /** The gateway's own transaction id (for refunds/audit), if present. */
    public static function transactionId(array $verification): ?string
    {
        $id = self::data($verification)['id'] ?? null;

        return $id !== null && $id !== '' ? (string) $id : null;
    }

    /**
     * Exact-match check for a claimed success. Returns null when the
     * verification matches the expected gateway/reference/amount/currency
     * exactly, otherwise a machine-readable mismatch reason.
     */
    public static function mismatchReason(
        string $gateway,
        array $verification,
        string $expectedReference,
        float $expectedAmountMajor,
        string $expectedCurrency,
        ?string $expectedGateway = null,
    ): ?string {
        if ($expectedGateway !== null && $expectedGateway !== ''
            && strtolower($expectedGateway) !== strtolower($gateway)) {
            return 'gateway_mismatch';
        }

        $reference = self::reference($gateway, $verification);
        if ($reference === null || $reference !== $expectedReference) {
            return 'reference_mismatch';
        }

        $amount = self::amountMajor($gateway, $verification);
        if ($amount === null
            || (int) round($amount * 100) !== (int) round($expectedAmountMajor * 100)) {
            return 'amount_mismatch';
        }

        $currency = self::currency($verification);
        if ($currency === null || $currency !== strtoupper($expectedCurrency)) {
            return 'currency_mismatch';
        }

        return null;
    }
}
