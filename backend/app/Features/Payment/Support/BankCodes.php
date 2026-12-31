<?php

namespace App\Features\Payment\Support;

/**
 * Nigerian fintech bank codes differ per gateway for the same
 * institution. The payout bank form historically stored the
 * Flutterwave codes for OPay (999992) and PalmPay (999991), so a
 * method saved "via Paystack" carried a code Paystack's
 * /bank/resolve does not recognise (Paystack lists OPay/Paycom as
 * 100004 and PalmPay as 100033) and Verify always failed with the
 * generic gateway error — the account itself was fine.
 *
 * Translation happens at the gateway boundary (resolve + transfer)
 * so already-stored methods verify and pay out without the
 * organizer deleting and re-adding the account, whichever code
 * variant was stored. Unknown codes pass through unchanged.
 */
final class BankCodes
{
    /** @var array<string, array{paystack: string, flutterwave: string}> */
    private const ALIASES = [
        // OPay Digital Services (Paycom)
        '999992' => ['paystack' => '100004', 'flutterwave' => '999992'],
        '100004' => ['paystack' => '100004', 'flutterwave' => '999992'],
        // PalmPay
        '999991' => ['paystack' => '100033', 'flutterwave' => '999991'],
        '100033' => ['paystack' => '100033', 'flutterwave' => '999991'],
    ];

    public static function forGateway(string $gateway, string $bankCode): string
    {
        $code = trim($bankCode);
        $gateway = strtolower(trim($gateway));

        return self::ALIASES[$code][$gateway] ?? $code;
    }
}
