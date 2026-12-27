<?php

namespace App\Features\Payment\Http\Controllers;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Features\Payment\Http\Requests\StoreOrganizerPayoutMethodRequest;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Http\Controllers\Controller;
use App\Services\PaymentGatewayService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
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

        $method = DB::transaction(function () use ($request, $organizer, $data, $isChange, $verificationStatus, $verifiedAt) {
            if (! empty($data['is_default'])) {
                $organizer->payoutMethods()->update(['is_default' => false]);
            }
            $method = $organizer->payoutMethods()->create([
                'bank_code' => $data['bank_code'],
                'bank_name' => $data['bank_name'] ?? null,
                'account_number' => $data['account_number'],
                'account_name' => $data['account_name'] ?? null,
                'is_default' => $data['is_default'] ?? false,
                'verification_status' => $verificationStatus,
                'verified_at' => $verifiedAt,
                'payout_available_at' => $isChange
                    ? now()->addHours((int) config('payouts.bank_change_cooling_off_hours', 48))
                    : null,
            ]);
            if ($organizer->payoutMethods()->count() === 1) {
                $method->update(['is_default' => true]);
            }
            $organizer->markPayoutMethodEverAdded();
            $this->auditLogService->log('payout_method.created', 'organizer_payout_method', $method->id, [
                'organizer_id' => $organizer->id,
                'bank_name' => $method->bank_name,
                'bank_account_last4' => $method->last4(),
                'is_default' => $method->is_default,
                'is_change' => $isChange,
                'verification_status' => $verificationStatus,
                'payout_available_at' => $method->payout_available_at?->toISO8601String(),
            ], $request->user()?->id);

            return $method;
        });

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
        $gateway = $validated['gateway'] ?? config('payouts.default_gateway', 'paystack');
        try {
            $resolved = $this->gatewayService->resolveBankAccount(
                $gateway, (string) $method->account_number, (string) $method->bank_code);
        } catch (\Throwable $e) {
            throw ValidationException::withMessages([
                'account_number' => ['Bank account could not be verified with the gateway. Check the account number and bank.'],
            ]);
        }
        $method->update([
            'account_name' => $resolved['account_name'] ?? $method->account_name,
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
        $bankFactorRevoked = DB::transaction(function () use ($organizer, $method, $request) {
            // Tombstone first: even if this was the only method, the
            // next add stays a password-gated, cooling-off change.
            $organizer->markPayoutMethodEverAdded();
            $method->delete();

            // Deleting the last verified method revokes the bank
            // factor (and downgrades the tier) unless another
            // verified method remains.
            return $this->verification->revokeBankFactorIfNoVerifiedMethod(
                $organizer, $request->user()?->id);
        });
        $this->auditLogService->log('payout_method.deleted', 'organizer_payout_method', $method->id, [
            'organizer_id' => $organizer->id,
            'bank_account_last4' => $last4,
            'was_verified' => $wasVerified,
            'bank_factor_revoked' => $bankFactorRevoked,
        ], $request->user()?->id);

        return response()->noContent();
    }
}
