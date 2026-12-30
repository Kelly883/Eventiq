<?php

namespace App\Features\Payment\Http\Controllers;

use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use App\Services\PaymentGatewayService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;

/**
 * Read-only account-name lookup for the payout bank form: given a
 * bank code + 10-digit account number, resolve the holder name via
 * the organizer's selected gateway so the UI can show the verified
 * name before submit. Creates nothing and moves no money; adding
 * the account still re-resolves server-side in
 * OrganizerPayoutMethodController::store.
 *
 * Probing guard: when the organizer has ever had a payout method,
 * this is a destination change, so — mirroring verifyBank — the
 * current password is required BEFORE any gateway call, so a stolen
 * session cannot harvest account names. First-ever accounts need no
 * password, matching store. Attempts are throttled per user
 * (payout-account-resolve) and audited with last4 only; the full
 * account number is never stored or returned.
 */
class ResolvePayoutAccountController extends Controller
{
    public function __construct(
        private PaymentGatewayService $gatewayService,
        private AuditLogService $auditLogService,
    ) {
    }

    /** POST /api/organizer/payout-methods/resolve-account */
    public function __invoke(Request $request): JsonResponse
    {
        $organizer = $request->user()->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }

        $validated = $request->validate([
            'gateway' => ['required', 'string', 'in:paystack,flutterwave'],
            'bank_code' => ['required', 'string', 'max:20'],
            // Nigerian NUBAN account numbers are 10 digits.
            'account_number' => ['required', 'string', 'regex:/^\d{10}$/'],
            'current_password' => ['sometimes', 'nullable', 'string'],
        ]);

        $isChange = $organizer->payoutMethods()->exists()
            || $organizer->everHadPayoutMethod();
        if ($isChange) {
            $password = $validated['current_password'] ?? null;
            if (! $password || ! Hash::check($password, $request->user()->getAuthPassword())) {
                throw ValidationException::withMessages([
                    'current_password' => ['Enter your current password so we can check the account name.'],
                ]);
            }
        }

        try {
            $resolved = $this->gatewayService->resolveBankAccount(
                $validated['gateway'],
                $validated['account_number'],
                $validated['bank_code'],
            );
        } catch (\Throwable $e) {
            $this->audit($request, $organizer->id, $validated, 'failed');
            // Unconfigured gateway is an honest 503, not a fake pass;
            // a definitive "could not resolve" is a 422.
            if (str_contains($e->getMessage(), 'not configured')) {
                return response()->json([
                    'error' => 'gateway_not_configured',
                    'message' => 'Account-name checking is not available yet because the payment gateway is not configured.',
                ], 503);
            }
            throw ValidationException::withMessages([
                'account_number' => ['We could not find an account with those details. Check the account number, bank and gateway.'],
            ]);
        }

        $accountName = trim((string) ($resolved['account_name'] ?? ''));
        if ($accountName === '') {
            $this->audit($request, $organizer->id, $validated, 'failed');
            throw ValidationException::withMessages([
                'account_number' => ['We could not find an account with those details. Check the account number, bank and gateway.'],
            ]);
        }

        $this->audit($request, $organizer->id, $validated, 'resolved');

        return response()->json([
            'account_name' => $accountName,
            'verified' => true,
            'gateway' => $validated['gateway'],
            'bank_code' => $validated['bank_code'],
            'account_number_last4' => substr($validated['account_number'], -4),
        ]);
    }

    /** Best-effort audit trail (last4 only) for name probing. */
    private function audit(Request $request, $organizerId, array $validated, string $result): void
    {
        try {
            $this->auditLogService->log('payout_account.resolve_attempt', 'organizer', $organizerId, [
                'organizer_id' => $organizerId,
                'gateway' => $validated['gateway'],
                'bank_code' => $validated['bank_code'],
                'bank_account_last4' => substr($validated['account_number'], -4),
                'result' => $result,
            ], $request->user()?->id);
        } catch (\Throwable $e) {
            Log::warning('payout_account.resolve_attempt audit failed', [
                'organizer_id' => $organizerId,
                'error' => $e->getMessage(),
            ]);
        }
    }
}
