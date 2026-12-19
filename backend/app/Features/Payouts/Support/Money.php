<?php

namespace App\Features\Payouts\Support;

/**
 * Decimal-string money math (bcmath). No floats anywhere near amounts.
 * All amounts are major units with 2dp (kobo precision for NGN).
 */
final class Money
{
    public static function normalize(string|int|float|null $amount): string
    {
        if ($amount === null || $amount === '') {
            return '0.00';
        }
        return self::round2((string) $amount);
    }

    /**
     * Reject sub-kobo precision (>2dp) instead of silently rounding
     * it: a price/amount of 10.005 must never become a 10.01 (or
     * 10.00) charge depending on which layer rounds first.
     */
    public static function assertKoboPrecision(string|int|float $amount): void
    {
        $value = is_float($amount)
            ? rtrim(rtrim(number_format($amount, 10, '.', ''), '0'), '.')
            : trim((string) $amount);

        if (! preg_match('/^-?\d+(\.\d{1,2})?$/', $value)) {
            throw new \InvalidArgumentException(
                "Amount {$value} has sub-kobo precision; amounts must have at most 2 decimal places."
            );
        }
    }

    /** Major units -> minor units (kobo), rejecting sub-kobo input. */
    public static function toMinor(string|int|float $amount): int
    {
        self::assertKoboPrecision($amount);

        return (int) bcmul(self::normalize($amount), '100', 0);
    }

    public static function add(string ...$amounts): string
    {
        $sum = '0';
        foreach ($amounts as $a) {
            $sum = bcadd($sum, self::normalize($a), 4);
        }
        return self::round2($sum);
    }

    public static function sub(string $a, string $b): string
    {
        return self::round2(bcsub(self::normalize($a), self::normalize($b), 4));
    }

    /** amount * percentage / 100, rounded half-up to 2dp. */
    public static function percent(string $amount, string|int|float $percentage): string
    {
        $raw = bcdiv(bcmul(self::normalize($amount), (string) $percentage, 6), '100', 6);
        return self::round2($raw);
    }

    public static function compare(string $a, string $b): int
    {
        return bccomp(self::normalize($a), self::normalize($b), 2);
    }

    public static function isPositive(string $a): bool
    {
        return self::compare($a, '0') > 0;
    }

    public static function max(string $a, string $b): string
    {
        return self::compare($a, $b) >= 0 ? self::normalize($a) : self::normalize($b);
    }

    public static function format(string|int|float|null $amount, ?string $currency = 'NGN'): string
    {
        $value = self::normalize($amount);
        $negative = str_starts_with($value, '-');
        $abs = $negative ? substr($value, 1) : $value;
        [$whole, $fraction] = array_pad(explode('.', $abs), 2, '00');
        $grouped = number_format((float) $whole, 0, '.', ',');
        $symbol = match (strtoupper($currency ?? 'NGN')) {
            'NGN' => '₦',
            'USD' => '$',
            'EUR' => '€',
            'GBP' => '£',
            'GHS' => '₵',
            'KES' => 'KSh ',
            'ZAR' => 'R',
            default => strtoupper($currency ?? 'NGN') . ' ',
        };
        return ($negative ? '-' : '') . $symbol . $grouped . '.' . str_pad($fraction, 2, '0');
    }

    private static function round2(string $value): string
    {
        // Half-up (away from zero) at 2dp via bcmath.
        $sign = str_starts_with($value, '-') ? -1 : 1;
        $abs = ltrim($value, '-');
        $rounded = bcadd($abs, '0.005', 2);
        return $sign < 0 && bccomp($rounded, '0', 2) !== 0 ? '-' . $rounded : $rounded;
    }
}
