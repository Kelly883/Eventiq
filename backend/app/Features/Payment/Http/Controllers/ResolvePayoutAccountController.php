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
 * Probing guard (audit 2026-12-30 #10/#11): the current password
 * is required BEFORE any gateway call for EVERY resolve, first
 * account included — a fresh self-service organizer account was
 * otherwise a holder-name oracle. The returned name is masked
 * (initials only) so the endpoint confirms "this looks like your
 * account" without disclosing third-party PII; the full name is
 * resolved server-side again at store and never returned here.
 * Attempts are throttled per user + IP + target account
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

        $password = $validated['current_password'] ?? null;
        if (! $password || ! Hash::check($password, $request->user()->getAuthPassword())) {
            throw ValidationException::withMessages([
                'current_password' => ['Enter your current password so we can check the account name.'],
            ]);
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
            // Masked only (see docblock): initials per name part.
            'account_name' => self::maskAccountName($accountName),
            'account_name_masked' => true,
            'verified' => true,
            'gateway' => $validated['gateway'],
            'bank_code' => $validated['bank_code'],
            'account_number_last4' => substr($validated['account_number'], -4),
        ]);
    }

    /** "ADEWALE BELLO" -> "A. B." — enough to recognise your own account. */
    public static function maskAccountName(string $name): string
    {
        $parts = preg_split('/\s+/', trim($name)) ?: [];
        $initials = array_map(
            fn ($part) => mb_strtoupper(mb_substr($part, 0, 1)) . '.',
            array_filter($parts, fn ($part) => $part !== '')
        );

        return implode(' ', $initials);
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
