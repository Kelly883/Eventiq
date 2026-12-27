<?php

namespace App\Features\OrganizerOnboarding\Controllers;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Http\Controllers\Controller;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use App\Services\TicketDeliveryService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\ValidationException;

/**
 * Self-service organizer onboarding: become an organizer, then verify
 * (phone OTP + bank account name-match) to lift Tier 0 gates.
 *
 * Phone codes reuse the delivery verification infrastructure: same
 * delivery_contact_verifications table, HMAC-hashed codes bound to the
 * target number, 15-minute expiry, 5 attempts, 60-second resend
 * cooldown, Termii SMS via TicketDeliveryService. The channel is
 * 'organizer_phone' so onboarding codes never clobber (or get consumed
 * as) delivery-contact codes. Unconfigured SMS is an honest 501.
 */
class OrganizerOnboardingController extends Controller
{
    private const OTP_CHANNEL = 'organizer_phone';
    private const CODE_TTL_MINUTES = 15;
    private const CODE_MAX_ATTEMPTS = 5;
    private const CODE_RESEND_COOLDOWN_SECONDS = 60;

    public function __construct(
        private OrganizerVerificationService $verification,
        private AuditLogService $auditLogService,
    ) {
    }

    /**
     * POST /api/organizers/become — idempotent. Grants the organizer
     * role (multi-role preserved: an admin stays admin, primary role
     * handling per User::assignRole) and creates the Organizer profile
     * when absent. 201 when the profile was created, 200 on replay.
     */
    public function become(Request $request): JsonResponse
    {
        $user = $request->user();

        // Ensure the organizer role BEFORE opening the transaction:
        // creating it inside one via firstOrCreate poisoned the
        // Postgres transaction (25P02) when the insert collided on
        // the lagging roles id sequence in production. See
        // Role::ensureByName().
        $role = Role::ensureByName('organizer', 'Organizer');

        // Production 2026-12-27 (second 500): SQLSTATE[25P02]
        // "current transaction is aborted" surfaced at the
        // hasRoleRaw() check inside the transaction, i.e. the
        // transaction was already poisoned before that query ran
        // (the only prior statement is the user row lock; on the
        // Neon pooler a lock wait/cancellation or a server
        // connection returned in aborted state surfaces exactly
        // like this, on the NEXT query). No statement inside the
        // transaction may be allowed to fail-and-continue, and a
        // poisoned attempt must not be user-visible: retry the
        // whole idempotent transaction on aborted-transaction /
        // concurrency SQLSTATEs, reconnecting between attempts so
        // a poisoned pooled connection is discarded.
        $attempt = 0;
        while (true) {
            $attempt++;
            try {
                [$organizer, $created] = DB::transaction(function () use ($user, $role) {
                    // Serialize concurrent become calls for the same
                    // user so the profile is created exactly once.
                    $lockedUser = User::whereKey($user->id)->lockForUpdate()->first() ?? $user;

                    // Conflict-safe pivot grant: insertOrIgnore
                    // (ON CONFLICT DO NOTHING) can never abort the
                    // transaction, unlike assignRole()'s
                    // syncWithoutDetaching + refreshRoles() chain.
                    if (Schema::hasTable('role_user')) {
                        DB::table('role_user')->insertOrIgnore([
                            'role_id' => $role->id,
                            'user_id' => $lockedUser->id,
                        ]);
                    }
                    // Legacy primary role only when empty: an admin
                    // stays admin.
                    if (empty($lockedUser->role_id) && Schema::hasColumn('users', 'role_id')) {
                        $lockedUser->forceFill([
                            'role_id' => $role->id,
                            'role' => $lockedUser->role ?: 'organizer',
                        ])->save();
                    }

                    // withTrashed: a deleted organizer profile keeps
                    // its row (soft-deleted, anonymized) and
                    // user_id/userId are unique, so a plain lookup
                    // misses it and the insert below 500s on the
                    // unique index — re-onboarding after profile
                    // deletion must restore that row instead.
                    // Schema-aware: production schema has diverged
                    // before (missing role/columns), so only query
                    // the owner columns that actually exist.
                    $ownerColumns = array_values(array_filter(
                        ['user_id', 'userId'],
                        fn ($col) => Schema::hasColumn('organizers', $col)
                    ));
                    $organizer = Organizer::withTrashed()
                        ->where(function ($q) use ($lockedUser, $ownerColumns) {
                            foreach ($ownerColumns as $i => $col) {
                                $i === 0
                                    ? $q->where($col, $lockedUser->id)
                                    : $q->orWhere($col, $lockedUser->id);
                            }
                        })
                        ->lockForUpdate()
                        ->first();
                    $created = false;
                    if ($organizer && $organizer->trashed()) {
                        // Fresh Tier 0 start: identity was anonymized
                        // on deletion and the old verification
                        // factors must not resurrect a verified tier.
                        // Fraud hold, payout history and first-publish
                        // approval are preserved.
                        $organizer->forceFill(array_filter([
                            'user_id' => $lockedUser->id,
                            'userId' => $lockedUser->id,
                            'displayName' => $lockedUser->name,
                            'email' => $lockedUser->email,
                            'verificationStatus' => 'unverified',
                            'verified_at' => null,
                            'verification_method' => null,
                            'phone_verified_at' => null,
                            'bank_verified_at' => null,
                            'isPublic' => false,
                        ], fn ($col) => Schema::hasColumn('organizers', $col), ARRAY_FILTER_USE_KEY));
                        $organizer->restore();
                        $created = true;
                    } elseif (! $organizer) {
                        $organizer = Organizer::create(array_filter([
                            'user_id' => $lockedUser->id,
                            'userId' => $lockedUser->id,
                            'displayName' => $lockedUser->name,
                            'email' => $lockedUser->email,
                            'verificationStatus' => 'unverified',
                            'isPublic' => false,
                            'currency' => config('organizer.currency', 'NGN'),
                            'country' => 'NG',
                        ], fn ($col) => Schema::hasColumn('organizers', $col), ARRAY_FILTER_USE_KEY));
                        $created = true;
                    }

                    return [$organizer, $created];
                });
                break;
            } catch (\Illuminate\Database\QueryException $e) {
                $state = (string) ($e->errorInfo[0] ?? $e->getCode());
                $retryable = in_array($state, ['25P02', '40001', '40P01', '55P03', '57014'], true);
                if (! $retryable || $attempt >= 3) {
                    throw $e;
                }
                // Discard the possibly-poisoned pooled connection
                // and retry the idempotent transaction.
                if (DB::transactionLevel() === 0) {
                    DB::reconnect();
                }
                usleep(200_000 * $attempt);
            }
        }

        $user->refreshRoles();

        if ($created) {
            // Post-commit: an audit write failure must never turn a
            // successful onboarding into a 500 the user retries.
            try {
                $this->auditLogService->log('organizer.onboarded', 'organizer', $organizer->id, [
                    'user_id' => $user->id,
                    'verificationStatus' => $organizer->verificationStatus,
                ], $user->id);
            } catch (\Throwable $e) {
            }
        }

        return response()->json([
            'message' => $created
                ? 'You are now an organizer. Complete verification to lift Tier 0 limits.'
                : 'You are already an organizer.',
            'organizer' => [
                'id' => $organizer->id,
                'displayName' => $organizer->displayName,
                'verificationStatus' => $this->verification->isVerified($organizer)
                    ? 'verified' : 'unverified',
            ],
            'roles' => $user->roles->pluck('name')->values()->all(),
        ], $created ? 201 : 200);
    }

    /** GET /api/organizers/me/verification */
    public function verificationStatus(Request $request): JsonResponse
    {
        $organizer = $this->requireOrganizer($request);

        return response()->json($this->verification->statusPayload($organizer));
    }

    /** POST /api/organizers/me/verification/phone/request {phone} */
    public function requestPhoneVerification(Request $request): JsonResponse
    {
        $organizer = $this->requireOrganizer($request);
        $validated = $request->validate([
            'phone' => ['required', 'string', 'max:32'],
        ]);
        $phone = $this->verification->normalizePhone($validated['phone']);
        if ($phone === null) {
            throw ValidationException::withMessages([
                'phone' => ['Enter a valid phone number, e.g. 0803 123 4567 or +2348031234567.'],
            ]);
        }

        if (! $this->smsConfigured()) {
            return response()->json([
                'error' => 'sms_not_configured',
                'message' => 'SMS verification is not available yet because no SMS provider is configured.',
            ], 501);
        }

        if ($this->verification->phoneVerified($organizer) && $organizer->phone === $phone) {
            return response()->json([
                'message' => 'This phone number is already verified.',
                'alreadyVerified' => true,
            ] + $this->verification->statusPayload($organizer));
        }

        $code = $this->issueCode($request->user(), $phone);
        $result = app(TicketDeliveryService::class)->sendViaSms(
            $phone,
            "Your Eventiq organizer verification code is {$code}. It expires in ".self::CODE_TTL_MINUTES.' minutes.',
        );
        if (! ($result['sent'] ?? false)) {
            $this->invalidateCodes($request->user());

            return response()->json([
                'error' => 'sms_send_failed',
                'message' => 'We could not send the SMS code. Please try again later.',
            ], 502);
        }

        return response()->json([
            'message' => 'Verification code sent by SMS.',
            'expiresInMinutes' => self::CODE_TTL_MINUTES,
        ]);
    }

    /** POST /api/organizers/me/verification/phone/confirm {phone, code} */
    public function confirmPhoneVerification(Request $request): JsonResponse
    {
        $organizer = $this->requireOrganizer($request);
        $validated = $request->validate([
            'phone' => ['required', 'string', 'max:32'],
            'code' => ['required', 'string', 'size:6'],
        ]);
        $phone = $this->verification->normalizePhone($validated['phone']);
        if ($phone === null) {
            throw ValidationException::withMessages([
                'phone' => ['Enter a valid phone number, e.g. 0803 123 4567 or +2348031234567.'],
            ]);
        }

        $this->consumeCode($request->user(), $phone, $validated['code']);

        DB::transaction(function () use ($organizer, $phone, $request) {
            $locked = Organizer::whereKey($organizer->id)->lockForUpdate()->firstOrFail();
            // Set together: the model phone-change guard exempts the
            // OTP confirm path (phone + phone_verified_at in one save).
            $locked->forceFill([
                'phone' => $phone,
                'phone_verified_at' => now(),
            ])->save();
            $organizer->setRawAttributes($locked->getAttributes(), true);
            $this->verification->completeVerificationIfEligible($locked, $request->user()->id);
            $organizer->setRawAttributes($locked->fresh()->getAttributes(), true);
        });

        $this->auditLogService->log('organizer.phone_verified', 'organizer', $organizer->id, [
            'phone_last4' => substr($phone, -4),
        ], $request->user()->id);

        return response()->json([
            'message' => 'Phone number verified.',
        ] + $this->verification->statusPayload($organizer->fresh()));
    }

    /**
     * POST /api/organizers/me/verification/bank
     * {gateway, bankCode, accountNumber, accountName, currentPassword?}
     *
     * Replacing an existing default destination through this
     * endpoint is a bank change like any other: it requires
     * password re-authentication (currentPassword, or
     * current_password) before any gateway call, and the saved
     * method starts the standard cooling-off. First-ever bank
     * verification and re-verifying the same default account do
     * not.
     *
     * Resolves the account holder name via the gateway and matches it
     * against the supplied name (see OrganizerVerificationService::
     * namesMatch for the rule). Mismatch or unresolvable account: 422,
     * no state change. On match the masked details are recorded on
     * the organizer and the account is saved as the default payout
     * method (encrypted at rest, existing convention; a changed
     * destination starts the standard cooling-off). Full account
     * number is never stored on the organizer row or returned.
     */
    public function verifyBank(Request $request, PaymentGatewayService $gateways): JsonResponse
    {
        $organizer = $this->requireOrganizer($request);
        $validated = $request->validate([
            'gateway' => ['required', 'string', 'in:paystack,flutterwave'],
            'bankCode' => ['required', 'string', 'max:16'],
            'accountNumber' => ['required', 'string', 'regex:/^\d{10}$/'],
            'accountName' => ['required', 'string', 'max:255'],
            'currentPassword' => ['sometimes', 'nullable', 'string'],
            'current_password' => ['sometimes', 'nullable', 'string'],
        ]);

        // Password gate BEFORE gateway resolution: a stolen session
        // must not redirect the default destination (or probe
        // account names) without the password.
        if ($this->replacesExistingDestination($organizer, $validated)) {
            $password = $validated['currentPassword'] ?? $validated['current_password'] ?? null;
            if (! $password || ! Hash::check($password, $request->user()->getAuthPassword())) {
                throw ValidationException::withMessages([
                    'currentPassword' => ['Password confirmation is required to change your payout bank account.'],
                ]);
            }
        }

        try {
            $resolved = $gateways->resolveBankAccount(
                $validated['gateway'],
                $validated['accountNumber'],
                $validated['bankCode'],
            );
        } catch (\Throwable $e) {
            // Unconfigured gateway is an honest 503, not a fake pass;
            // a definitive "could not resolve" is a 422.
            if (str_contains($e->getMessage(), 'not configured')) {
                return response()->json([
                    'error' => 'gateway_not_configured',
                    'message' => 'Bank verification is not available yet because the payment gateway is not configured.',
                ], 503);
            }
            throw ValidationException::withMessages([
                'accountNumber' => ['We could not resolve this bank account. Check the account number and bank.'],
            ]);
        }

        $resolvedName = trim((string) ($resolved['account_name'] ?? ''));
        if ($resolvedName === ''
            || ! $this->verification->namesMatch($validated['accountName'], $resolvedName)) {
            $this->auditLogService->log('organizer.bank_verification_failed', 'organizer', $organizer->id, [
                'gateway' => $validated['gateway'],
                'bank_code' => $validated['bankCode'],
                'bank_account_last4' => substr($validated['accountNumber'], -4),
                'reason' => 'name_mismatch',
            ], $request->user()->id);

            throw ValidationException::withMessages([
                'accountName' => ['The account name does not match the name on this bank account.'],
            ]);
        }

        DB::transaction(function () use ($organizer, $validated, $resolvedName, $request) {
            $locked = Organizer::whereKey($organizer->id)->lockForUpdate()->firstOrFail();
            $locked->forceFill([
                'bank_verified_at' => now(),
                'bank_verification_gateway' => $validated['gateway'],
                'bank_code' => $validated['bankCode'],
                'bank_account_last4' => substr($validated['accountNumber'], -4),
                'bank_account_name' => $resolvedName,
            ])->save();

            $this->savePayoutMethod($locked, $validated, $resolvedName);
            $this->verification->completeVerificationIfEligible($locked, $request->user()->id);
        });

        $this->auditLogService->log('organizer.bank_verified', 'organizer', $organizer->id, [
            'gateway' => $validated['gateway'],
            'bank_code' => $validated['bankCode'],
            'bank_account_last4' => substr($validated['accountNumber'], -4),
        ], $request->user()->id);

        return response()->json([
            'message' => 'Bank account verified.',
        ] + $this->verification->statusPayload($organizer->fresh()));
    }

    /**
     * Whether this bank verification would replace/promote over an
     * existing destination (anything other than re-verifying the
     * exact current default account, or a first-ever method).
     */
    private function replacesExistingDestination(Organizer $organizer, array $validated): bool
    {
        if (! $organizer->payoutMethods()->exists()) {
            // Deleted-everything state: re-adding a destination is
            // still a change (tombstone), so it needs the password.
            return $organizer->everHadPayoutMethod();
        }
        $existingDefault = $organizer->payoutMethods()
            ->where('is_default', true)->first();

        return ! ($existingDefault
            && $existingDefault->bank_code === $validated['bankCode']
            && (string) $existingDefault->account_number === $validated['accountNumber']);
    }

    /**
     * Save the verified account as the default payout destination,
     * mirroring OrganizerPayoutMethodController conventions: encrypted
     * account number, verification_status verified, and the standard
     * cooling-off when this replaces a different existing destination.
     */
    private function savePayoutMethod(Organizer $organizer, array $validated, string $resolvedName): void
    {
        $existingDefault = $organizer->payoutMethods()
            ->orderByDesc('is_default')->first();
        $sameAccount = $existingDefault
            && $existingDefault->bank_code === $validated['bankCode']
            && $existingDefault->last4() === substr($validated['accountNumber'], -4)
            && (string) $existingDefault->account_number === $validated['accountNumber'];

        if ($sameAccount) {
            $existingDefault->update([
                'account_name' => $resolvedName,
                'verification_status' => 'verified',
                'verified_at' => now(),
                'is_default' => true,
            ]);
            $organizer->markPayoutMethodEverAdded();

            return;
        }

        $isChange = $organizer->payoutMethods()->exists()
            || $organizer->everHadPayoutMethod();
        $organizer->payoutMethods()->update(['is_default' => false]);
        $organizer->payoutMethods()->create([
            'bank_code' => $validated['bankCode'],
            'account_number' => $validated['accountNumber'],
            'account_name' => $resolvedName,
            'is_default' => true,
            'verification_status' => 'verified',
            'verified_at' => now(),
            'payout_available_at' => $isChange
                ? now()->addHours((int) config('payouts.bank_change_cooling_off_hours', 48))
                : null,
        ]);
        $organizer->markPayoutMethodEverAdded();
    }

    private function requireOrganizer(Request $request): Organizer
    {
        $user = $request->user();
        $organizer = $user?->organizer
            ?? ($user ? Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->first() : null);
        if (! $organizer) {
            abort(response()->json([
                'message' => 'Forbidden — organizer profile required. Become an organizer first.',
            ], 403));
        }

        return $organizer;
    }

    private function smsConfigured(): bool
    {
        return ! empty(config('ticket-delivery.sms.api_key'))
            && ! empty(config('ticket-delivery.sms.sender_id'));
    }

    private function codeHash(string $target, string $code): string
    {
        return hash_hmac('sha256', self::OTP_CHANNEL."|{$target}|{$code}", (string) config('app.key'));
    }

    /** Issue a fresh code, replacing any outstanding one. */
    private function issueCode(User $user, string $target): string
    {
        if (! Schema::hasTable('delivery_contact_verifications')) {
            abort(503, 'Verification is temporarily unavailable.');
        }
        $latest = DB::table('delivery_contact_verifications')
            ->where('user_id', $user->id)->where('channel', self::OTP_CHANNEL)
            ->orderByDesc('id')->first();
        if ($latest && $latest->consumed_at === null
            && now()->diffInSeconds($latest->created_at, true) < self::CODE_RESEND_COOLDOWN_SECONDS) {
            throw ValidationException::withMessages([
                'phone' => ['Please wait a minute before requesting another code.'],
            ]);
        }
        $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        DB::table('delivery_contact_verifications')
            ->where('user_id', $user->id)->where('channel', self::OTP_CHANNEL)
            ->whereNull('consumed_at')->delete();
        DB::table('delivery_contact_verifications')->insert([
            'user_id' => $user->id,
            'channel' => self::OTP_CHANNEL,
            'target_hash' => hash('sha256', $target),
            'code_hash' => $this->codeHash($target, $code),
            'attempts' => 0,
            'expires_at' => now()->addMinutes(self::CODE_TTL_MINUTES),
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        return $code;
    }

    /** Verify + consume a code, or throw a 422. Never marks verified. */
    private function consumeCode(User $user, string $target, string $code): void
    {
        if (! Schema::hasTable('delivery_contact_verifications')) {
            throw ValidationException::withMessages(['code' => ['That code is invalid or has expired.']]);
        }
        $row = DB::table('delivery_contact_verifications')
            ->where('user_id', $user->id)->where('channel', self::OTP_CHANNEL)
            ->whereNull('consumed_at')->orderByDesc('id')->first();
        $invalid = ! $row
            || ! hash_equals((string) $row->target_hash, hash('sha256', $target))
            || now()->greaterThan($row->expires_at)
            || (int) $row->attempts >= self::CODE_MAX_ATTEMPTS;
        if ($invalid) {
            throw ValidationException::withMessages(['code' => ['That code is invalid or has expired. Request a new one.']]);
        }
        if (! hash_equals((string) $row->code_hash, $this->codeHash($target, $code))) {
            DB::table('delivery_contact_verifications')->where('id', $row->id)
                ->increment('attempts');
            throw ValidationException::withMessages(['code' => ['That code is incorrect.']]);
        }
        DB::table('delivery_contact_verifications')->where('id', $row->id)
            ->update(['consumed_at' => now(), 'updated_at' => now()]);
    }

    private function invalidateCodes(User $user): void
    {
        if (Schema::hasTable('delivery_contact_verifications')) {
            DB::table('delivery_contact_verifications')
                ->where('user_id', $user->id)->where('channel', self::OTP_CHANNEL)
                ->whereNull('consumed_at')->delete();
        }
    }
}
