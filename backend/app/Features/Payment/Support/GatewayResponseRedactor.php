<?php

namespace App\Features\Payment\Support;

/**
 * Single redactor for anything persisted from a gateway payload
 * (payments.gateway_response, transactions.gateway_response,
 * refund_requests.payment_gateway_response, audit gateway_data).
 *
 * Gateway verify/charge responses carry CHARGEABLE secrets — Paystack
 * data.authorization.authorization_code, Flutterwave data.card.token —
 * which must never sit in plaintext in a JSON column that admin
 * surfaces, exports or a DB leak could expose. Redaction is recursive
 * and key-based (case/camelCase/underscore insensitive).
 *
 * Deliberately NOT redacted: authorization_url / link (the redirect
 * the buyer must follow, replayed from gateway_response on an
 * idempotent checkout replay), last4/brand/bank, references, amounts.
 * The chargeable token itself is captured separately into the
 * encrypted payment_methods store by PaymentMethodCaptureService,
 * which reads the in-memory verification — never this stored copy.
 */
final class GatewayResponseRedactor
{
    public const REDACTED = '[redacted]';

    /** Joined (lowercase, alphanumeric-only) keys that are always secret. */
    private const SECRET_KEYS = [
        'authorizationcode', 'cardtoken', 'chargetoken', 'token',
        'accesstoken', 'refreshtoken', 'bearertoken', 'otp', 'pin',
        'cvv', 'cvc', 'cardnumber', 'pan', 'password', 'secret',
        'secretkey', 'apikey', 'privatekey', 'encryptionkey',
        'webhooksecret', 'verifhash', 'signature',
        // Audit #57 residual: gateway transfer/recipient payloads
        // echo the holder name; persisted copies must not carry it
        // (the verified name lives only in the payout-method store).
        'accountname', 'recipientname', 'fullname', 'beneficiaryname',
        'holdername',
    ];

    /** Keys that look sensitive but are safe/needed verbatim. */
    private const SAFE_KEYS = ['authorizationurl', 'authorizationtype'];

    public static function redact(mixed $value): mixed
    {
        if (is_string($value)) {
            $decoded = json_decode($value, true);

            return is_array($decoded) ? self::redact($decoded) : $value;
        }
        if (! is_array($value)) {
            return $value;
        }

        $out = [];
        foreach ($value as $key => $item) {
            if (is_string($key) && self::isSecretKey($key)) {
                $out[$key] = self::REDACTED;
            } else {
                $out[$key] = self::redact($item);
            }
        }

        return $out;
    }

    /** True when redact() would change the value (scrub sizing). */
    public static function needsRedaction(mixed $value): bool
    {
        return self::redact($value) !== $value;
    }

    private static function isSecretKey(string $key): bool
    {
        $joined = strtolower((string) preg_replace('/[^a-zA-Z0-9]/', '', $key));
        if (in_array($joined, self::SAFE_KEYS, true)) {
            return false;
        }
        if (in_array($joined, self::SECRET_KEYS, true)) {
            return true;
        }

        // Compound names: authorization_code, card_token, flw_token...
        // (but never authorization_url — handled by SAFE_KEYS above).
        return str_ends_with($joined, 'authorizationcode')
            || str_ends_with($joined, 'cardtoken')
            || str_contains($joined, 'secret');
    }
}
