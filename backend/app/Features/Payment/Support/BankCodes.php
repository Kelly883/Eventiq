<?php

namespace App\Features\Payment\Support;

/**
 * Canonical gateway codes for Nigerian fintech wallets.
 *
 * Paystack's own bank list (GET api.paystack.co/bank?country=nigeria,
 * checked 2027-01-01) lists OPay Digital Services Limited (OPay),
 * slug "paycom", as 999992 and PalmPay as 999991 — the same codes
 * Flutterwave uses. The 100004 / 100033 values seen in other
 * directories are NIP institution codes, not Paystack bank codes:
 * sending 100004 to Paystack /bank/resolve returns
 * "Unknown bank code: 100004" (live log 2027-01-01).
 *
 * Normalise the NIP variants to the gateway code at the gateway
 * boundary (resolve + transfer) so a method stored with either
 * variant verifies and pays out without delete-and-re-add.
 * Unknown codes pass through unchanged.
 */
final class BankCodes
{
    /** @var array<string, string> alias => canonical gateway code */
    private const ALIASES = [
        // OPay Digital Services (Paycom): 100004 is the NIP code.
        '999992' => '999992',
        '100004' => '999992',
        // PalmPay: 100033 is the NIP code.
        '999991' => '999991',
        '100033' => '999991',
    ];

    public static function forGateway(string $gateway, string $bankCode): string
    {
        $code = trim($bankCode);

        return self::ALIASES[$code] ?? $code;
    }
}
