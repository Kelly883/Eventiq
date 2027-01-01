<?php

namespace App\Features\Payment\Http\Controllers;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Features\Payment\Http\Requests\StoreOrganizerPayoutMethodRequest;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Http\Controllers\Controller;
use App\Services\PaymentGatewayService;
use Illuminate\Http\Request;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;

/**
 * Organizer bank destinations. Account numbers are encrypted at rest
 * and only last4 is exposed/audited. Changing an existing destination
 * requires password re-authentication and starts a cooling-off period
 * (config payouts.bank_change_cooling_off_hours) during which payouts
 * to the new account are blocked. Gateway account resolution verifies
 * the holder name when available.
 *
 * Delete-then-add is not a bypass: deleting a method also requires
 * password re-authentication, and the ever-added tombstone on the
 * organizer means an add after deleting everything is still a change
 * (password + cooling-off), never a fresh "first" account. Deleting
 * the last verified method revokes the bank verification factor.
 */
class OrganizerPayoutMethodController extends Controller
{
    public function __construct(
        private AuditLogService $auditLogService,
        private PaymentGatewayService $gatewayService,
        private OrganizerVerificationService $verification,
    ) {
    }

    /** GET /api/organizer/payout-methods */
    public function index(Request $request)
    {
        $organizer = $request->user()->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }

        return response()->json([
            'data' => $organizer->payoutMethods()->get()
                ->map(fn (OrganizerPayoutMethod $m) => $m->toApiArray())->values(),
            // The UI needs both to be honest before submit: whether
            // the next add is a password-gated change (even with zero
            // methods on file) and why payouts may be blocked.
            'has_had_payout_method' => $organizer->everHadPayoutMethod()
                || $organizer->payoutMethods()->exists(),
            'verification' => $this->verification->statusPayload($organizer),
        ]);
    }

    /** POST /api/organizer/payout-methods */
    public function store(StoreOrganizerPayoutMethodRequest $request)
    {
        $organizer = $request->user()->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }
        $data = $request->validated();
        // A change is any add after the organizer has ever had a
        // method — deleting all methods first does not reset this.
        $isChange = $organizer->payoutMethods()->exists()
            || $organizer->everHadPayoutMethod();

        if ($isChange) {
            $password = $data['current_password'] ?? null;
            if (! $password || ! Hash::check($password, $request->user()->getAuthPassword())) {
                throw ValidationException::withMessages([
                    'current_password' => ['Password confirmation is required to change your payout bank account.'],
                ]);
            }
        }

        // Verify holder name via gateway resolution when possible. A
        // definitive resolution replaces the supplied account_name; a
        // gateway outage leaves the method unverified (not rejected),
        // and processing can require verification via config.
        $verificationStatus = 'unverified';
        $verifiedAt = null;
        $gateway = $data['gateway'] ?? config('payouts.default_gateway', 'paystack');
        try {
            $resolved = $this->gatewayService->resolveBankAccount(
                $gateway, $data['account_number'], $data['bank_code']);
            if (! empty($resolved['account_name'])) {
                $data['account_name'] = $resolved['account_name'];
                $verificationStatus = 'verified';
                $verifiedAt = now();
            }
        } catch (\Throwable) {
            $verificationStatus = 'unverified';
        }

        // Fail closed for verified-tier organizers: silently saving
        // an unverified destination would leave a payout-eligible
        // organizer pointing at an account the gateway never
        // confirmed. Unverified organizers may still save one (they
        // cannot be paid until verification completes, and the UI
        // labels it Not verified); config
        // payouts.require_verified_bank_account separately gates
        // processing for everyone.
        if ($verificationStatus !== 'verified' && $organizer->isVerifiedTier()) {
            throw ValidationException::withMessages([
                'account_number' => ['We could not verify this bank account with the gateway, so it was not saved. Check the account number and bank code, or try again when the gateway is available.'],
            ]);
        }

        // Autocommit essential path (prod 2026-12-30): the previous
        // DB::transaction shape 500ed SQLSTATE 25P02 on the Neon
        // pooler — the schema query in the model's saving hook was
        // the statement that surfaced the aborted transaction, same
        // class as publish/checkout/fraud-review. So: clear any
        // inherited aborted state, then single statements only.
        // Default is decided BEFORE the insert (requested, or first
        // method ever on file) instead of insert-then-fix-up; the
        // previous defaults are snapshotted so a failed insert
        // restores them (compensating update, reverse order).
        \App\Support\AbortedConnectionGuard::clear('payout_method.store', (string) $request->user()?->id);
        $wantDefault = ! empty($data['is_default'])
            || ! $organizer->payoutMethods()->exists();
        $previousDefaultIds = $wantDefault
            ? $organizer->payoutMethods()->where('is_default', true)->pluck('id')->all()
            : [];
        if ($wantDefault && $previousDefaultIds !== []) {
            $this->retryPoolerState(fn () => $organizer->payoutMethods()
                ->whereIn('id', $previousDefaultIds)
                ->update(['is_default' => false]));
        }
        try {
            $method = $this->retryPoolerState(fn () => $organizer->payoutMethods()->create([
                'bank_code' => $data['bank_code'],
                'bank_name' => $data['bank_name'] ?? null,
                'account_number' => $data['account_number'],
                'account_name' => $data['account_name'] ?? null,
                // Persist the gateway that resolved this account so
                // a later Verify never borrows the add-form selector.
                'gateway' => $gateway,
                'is_default' => $wantDefault,
                'verification_status' => $verificationStatus,
                'verified_at' => $verifiedAt,
                'payout_available_at' => $isChange
                    ? now()->addHours((int) config('payouts.bank_change_cooling_off_hours', 48))
                    : null,
            ]));
        } catch (\Throwable $e) {
            if ($previousDefaultIds !== []) {
                try {
                    $organizer->payoutMethods()
                        ->whereIn('id', $previousDefaultIds)
                        ->update(['is_default' => true]);
                } catch (\Throwable $compensationError) {
                    Log::error('payout_method.store_default_restore_failed', [
                        'organizer_id' => $organizer->id,
                        'error' => $compensationError->getMessage(),
                    ]);
                }
            }
            throw $e;
        }
        $this->retryPoolerState(fn () => $organizer->markPayoutMethodEverAdded());
        // Audit insert is its own statement and self-swallowing
        // (AuditLogService logs + returns null on failure); it can
        // no longer poison or roll back the created method.
        $this->auditLogService->log('payout_method.created', 'organizer_payout_method', $method->id, [
            'organizer_id' => $organizer->id,
            'bank_name' => $method->bank_name,
            'bank_account_last4' => $method->last4(),
            'is_default' => $method->is_default,
            'gateway' => $gateway,
            'is_change' => $isChange,
            'verification_status' => $verificationStatus,
            'payout_available_at' => $method->payout_available_at?->toISO8601String(),
        ], $request->user()?->id);

        return response()->json($method->fresh()->toApiArray(), 201);
    }

    /** POST /api/organizer/payout-methods/{id}/verify */
    public function verify(Request $request, int $id)
    {
        $organizer = $request->user()->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }
        $validated = $request->validate([
            'gateway' => ['sometimes', 'nullable', 'in:paystack,flutterwave'],
        ]);
        $method = $organizer->payoutMethods()->where('id', $id)->firstOrFail();
        // The method's own stored gateway wins — a request gateway
        // that disagrees (e.g. an older UI sending the add-form
        // selector) must not probe the wrong gateway. Only legacy
        // rows with no stored gateway take the caller's explicit
        // per-method choice, and there is no silent default: guessing
        // Paystack is exactly the mismatch this fixes.
        $gateway = $method->gateway ?: ($validated['gateway'] ?? null);
        if (! $gateway) {
            throw ValidationException::withMessages([
                'gateway' => ['Choose which gateway should verify this account (Paystack or Flutterwave).'],
            ]);
        }
        try {
            $resolved = $this->gatewayService->resolveBankAccount(
                $gateway, (string) $method->account_number, (string) $method->bank_code);
        } catch (\Throwable $e) {
            // Log the sanitized gateway reason (services mask digit
            // runs; never log the full account number) so a Verify
            // failure is diagnosable instead of a generic dead end —
            // e.g. Paystack rejecting the NIP code 100004 for OPay.
            Log::warning('payout_method.verify_failed', [
                'organizer_id' => $organizer->id,
                'method_id' => $method->id,
                'gateway' => $gateway,
                'bank_code' => $method->bank_code,
                'bank_account_last4' => $method->last4(),
                'error' => $e->getMessage(),
            ]);
            if (str_contains($e->getMessage(), 'not configured')) {
                throw ValidationException::withMessages([
                    'account_number' => ['Bank verification is not available yet because the payment gateway is not configured.'],
                ]);
            }
            throw ValidationException::withMessages([
                'account_number' => ['Bank account could not be verified with the gateway. Check the account number and bank.'],
            ]);
        }
        $method->update([
            'account_name' => $resolved['account_name'] ?? $method->account_name,
            // Persist the gateway that just verified it, so legacy
            // rows stop needing a per-method choice after this.
            'gateway' => $gateway,
            'verification_status' => 'verified',
            'verified_at' => now(),
        ]);
        $this->auditLogService->log('payout_method.verified', 'organizer_payout_method', $method->id, [
            'organizer_id' => $organizer->id,
            'bank_account_last4' => $method->last4(),
            'gateway' => $gateway,
        ], $request->user()?->id);

        return response()->json($method->fresh()->toApiArray());
    }

    /** DELETE /api/organizer/payout-methods/{id} */
    public function destroy(Request $request, int $id)
    {
        $organizer = $request->user()->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }
        $method = $organizer->payoutMethods()->where('id', $id)->firstOrFail();

        // Removing a destination is as sensitive as changing it: a
        // stolen session must not be able to delete the real account
        // (the first step of a delete-then-add hijack) without the
        // password.
        $validated = $request->validate([
            'current_password' => ['required', 'string'],
        ]);
        if (! Hash::check($validated['current_password'], $request->user()->getAuthPassword())) {
            throw ValidationException::withMessages([
                'current_password' => ['Password confirmation is required to remove your payout bank account.'],
            ]);
        }

        $last4 = $method->last4();
        $wasVerified = $method->isVerified();
        // Autocommit, same pooler reason as store(): tombstone,
        // delete and bank-factor revocation are single statements
        // in that order. Tombstone first: even if this was the only
        // method, the next add stays a password-gated, cooling-off
        // change. Revocation is idempotent, so transient pooler
        // states retry safely.
        \App\Support\AbortedConnectionGuard::clear('payout_method.destroy', (string) $request->user()?->id);
        $this->retryPoolerState(fn () => $organizer->markPayoutMethodEverAdded());
        $this->retryPoolerState(fn () => $method->delete());
        $bankFactorRevoked = $this->retryPoolerState(
            fn () => $this->verification->revokeBankFactorIfNoVerifiedMethod(
                $organizer, $request->user()?->id));

        $this->auditLogService->log('payout_method.deleted', 'organizer_payout_method', $method->id, [
            'organizer_id' => $organizer->id,
            'bank_account_last4' => $last4,
            'was_verified' => $wasVerified,
            'bank_factor_revoked' => $bankFactorRevoked,
        ], $request->user()?->id);

        return response()->noContent();
    }

    /**
     * Retry a single statement on transient Neon-pooler states
     * where the statement provably did not apply (25P02 aborted
     * transaction, 40001/40P01 serialization/deadlock, 55P03 lock
     * not available), clearing the connection between attempts.
     * Ambiguous failures are never retried.
     */
    private function retryPoolerState(callable $statement): mixed
    {
        $attempt = 0;
        while (true) {
            try {
                return $statement();
            } catch (QueryException $e) {
                $state = (string) ($e->errorInfo[0] ?? $e->getCode());
                if (++$attempt >= 3
                    || ! in_array($state, ['25P02', '40001', '40P01', '55P03'], true)) {
                    throw $e;
                }
                Log::warning('payout_method.retrying_pooler_state', [
                    'attempt' => $attempt,
                    'sqlstate' => $state,
                ]);
                \App\Support\AbortedConnectionGuard::clear('payout_method.retry');
            }
        }
    }
}
