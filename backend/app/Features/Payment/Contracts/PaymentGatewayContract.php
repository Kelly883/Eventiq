<?php

namespace App\Features\Payment\Contracts;

/**
 * Shared contract both PaystackService and FlutterwaveService implement.
 * Adding a third gateway later means: implement this interface, add one
 * case to PaymentGatewayService::resolveGateway() - no other changes.
 */
interface PaymentGatewayContract
{
    /**
     * @param array $data Expected keys: email, amount, reference,
     *   callback_url, metadata
     */
    public function initializeTransaction(array $data);

    public function verifyTransaction(string $reference);

    /**
     * @param  string|null  $idempotencyReference  Deterministic merchant
     *   reference for this refund intent, persisted locally BEFORE the
     *   call. Paystack enforces it as the unique refund `reference`;
     *   Flutterwave has no unique refund reference, so it is carried in
     *   `comments` and matched on reconciliation.
     */
    public function refund(string $transactionId, float $amount = null, string $reason = '', ?string $idempotencyReference = null);

    /**
     * Find a previously-created refund for $transactionId carrying the
     * deterministic $idempotencyReference (crash/retry reconciliation:
     * the gateway accepted the refund but we crashed before recording
     * it). Returns the gateway refund record, or null when the gateway
     * definitively has no such refund. Throws when the lookup itself
     * fails — callers must fail closed and NOT issue a fresh refund.
     */
    public function findRefundByReference(string $transactionId, string $idempotencyReference): ?array;

    /**
     * Initiate a bank transfer (organizer payout).
     *
     * @param array $bankDetails Expected keys: account_number, bank_code,
     *   account_name (account_name only required by Paystack's transfer-
     *   recipient step; Flutterwave doesn't need it)
     */
    public function transfer(float $amount, array $bankDetails, string $narration, string $reference): array;

    public function checkTransferStatus(string $transferReference): array;

    /**
     * Resolve a bank account number to its holder name for payout
     * destination verification. Returns ['account_name' => string]
     * or throws when the gateway cannot resolve it.
     */
    public function resolveBankAccount(string $accountNumber, string $bankCode): array;
}
