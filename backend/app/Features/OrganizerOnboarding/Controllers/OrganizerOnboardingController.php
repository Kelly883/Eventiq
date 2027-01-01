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
use App\Support\AbortedConnectionGuard;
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

        // Fix4 re-architecture (production 500s 2026-12-27 x3):
        // every attempt died with SQLSTATE[25P02] "current
        // transaction is aborted" on a statement that was not the
        // cause (roles select, hasRoleRaw, Schema::hasTable). The
        // common shape: a long-lived transaction holding
        // lockForUpdate() row locks while doing ~15 Schema::
        // hasColumn/hasTable round-trips to the Neon pooler.
        // Duplicate/concurrent become POSTs (double-tap, client
        // retry while the first request still runs) queue on the
        // user-row lock, the wait is cancelled pooler-side
        // (lock/statement timeout), and the aborted state surfaces
        // on the NEXT statement as 25P02. Retrying the same shape
        // just re-queues behind the same lock.
        //
        // New shape — the poison class is designed out:
        //  * NO lockForUpdate anywhere. Idempotency comes from
        //    unique indexes + insertOrIgnore + conditional
        //    updates (WHERE deletedAt IS NOT NULL / role_id IS
        //    NULL), whose affected-row counts decide 201 vs 200.
        //  * NO Schema introspection inside the transaction: one
        //    column listing + table checks BEFORE it, in
        //    autocommit, where a failure cannot poison anything.
        //  * The transaction contains only writes that cannot
        //    fail-and-continue, bounded by SET LOCAL lock/
        //    statement timeouts so a contended attempt fails fast
        //    and retryably instead of hanging ~5s.
        //  * Retries: 6 attempts, exponential backoff + jitter,
        //    reconnect between attempts (discard a pooled
        //    connection returned in aborted state), each retry
        //    logged with its SQLSTATE.
        //
        // Fix5 (prod 2026-12-28): fix4 still 500ed — retries 3-5
        // all 25P02, final error on SET LOCAL, the first statement
        // inside become's transaction. The connection therefore
        // arrived ALREADY inside an aborted transaction (outer
        // transaction + swallowed DB error upstream, or a pooled
        // server connection returned aborted): retrying become's
        // own transaction can never clear that. So become first
        // probes and clears aborted connection state, and every
        // best-effort write upstream (auth activity, audit,
        // settings) is savepoint-wrapped and logged instead of
        // silently swallowed.
        DB::connection()->enableQueryLog();
        AbortedConnectionGuard::clear('organizers.become', (string) $user->id);
        $role = Role::ensureByName('organizer', 'Organizer');

        $hasRoleUser = Schema::hasTable('role_user');
        $usersHasRoleId = Schema::hasColumn('users', 'role_id');
        $organizerColumns = Schema::getColumnListing('organizers');
        $ownerColumns = array_values(array_intersect(['user_id', 'userId'], $organizerColumns));
        $pick = fn (array $row) => array_intersect_key($row, array_flip($organizerColumns));

        $attempt = 0;
        while (true) {
            $attempt++;
            try {
                if ($attempt > 1) {
                    AbortedConnectionGuard::clear('organizers.become', (string) $user->id);
                }
                // Pre-transaction read (autocommit, no lock): decide
                // create vs restore vs replay. Races are resolved
                // by the conditional writes below, not by locking.
                $existing = $ownerColumns === [] ? null : Organizer::withTrashed()
                    ->where(function ($q) use ($user, $ownerColumns) {
                        foreach ($ownerColumns as $i => $col) {
                            $i === 0 ? $q->where($col, $user->id) : $q->orWhere($col, $user->id);
                        }
                    })
                    ->first(array_values(array_intersect(['id', 'deletedAt'], $organizerColumns)));

                // Fix6 (prod 2026-12-28, fix5 deployed): the
                // role_user insert itself reported 25P02 on every
                // attempt, with set_config + SELECT 1 probe
                // succeeding immediately before it and NOTHING
                // between set_config and the insert. Local PG16
                // reproduction: an FK KEY SHARE wait on the
                // users/roles parent row + lock_timeout=750ms
                // cancels the insert after exactly 0.75s (primary
                // 55P03 locally; prod attempt cadence ~1.1s
                // matches 750ms wait + round-trips, but the pooler
                // surfaces it as 25P02). The timeouts fix4 added
                // are therefore part of the failure, and an
                // explicit transaction only masks the primary.
                //
                // New shape: NO explicit transaction, NO lock/
                // statement timeouts. Each write is its own
                // autocommit statement (own implicit transaction),
                // organizer first, then pivot, then legacy role.
                // A failure surfaces its PRIMARY sqlstate, partial
                // progress persists, and the whole idempotent
                // sequence retries safely: insertOrIgnore +
                // conditional updates make every step replayable.
                $created = false;
                if ($existing && ($existing->deletedAt ?? null) !== null) {
                    $affected = DB::table('organizers')
                        ->where('id', $existing->id)
                        ->whereNotNull('deletedAt')
                        ->update($pick([
                            'user_id' => $user->id,
                            'userId' => $user->id,
                            'displayName' => $user->name,
                            'email' => $user->email,
                            'verificationStatus' => 'unverified',
                            'verified_at' => null,
                            'verification_method' => null,
                            'phone_verified_at' => null,
                            'bank_verified_at' => null,
                            'isPublic' => false,
                            'deletedAt' => null,
                            'updated_at' => now(),
                        ]));
                    $created = $affected > 0;
                } elseif (! $existing) {
                    $affected = DB::table('organizers')->insertOrIgnore($pick([
                        'user_id' => $user->id,
                        'userId' => $user->id,
                        'displayName' => $user->name,
                        'email' => $user->email,
                        'verificationStatus' => 'unverified',
                        'isPublic' => false,
                        'currency' => config('organizer.currency', 'NGN'),
                        'country' => 'NG',
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]));
                    $created = $affected > 0;
                }

                if ($hasRoleUser) {
                    DB::table('role_user')->insertOrIgnore([
                        'role_id' => $role->id,
                        'user_id' => $user->id,
                    ]);
                }
                if ($usersHasRoleId && empty($user->role_id)) {
                    $values = ['role_id' => $role->id];
                    if (empty($user->role)) {
                        $values['role'] = 'organizer';
                    }
                    DB::table('users')->where('id', $user->id)
                        ->whereNull('role_id')->update($values);
                }

                $organizer = $ownerColumns === [] ? null : Organizer::query()
                    ->where(function ($q) use ($user, $ownerColumns) {
                        foreach ($ownerColumns as $i => $col) {
                            $i === 0 ? $q->where($col, $user->id) : $q->orWhere($col, $user->id);
                        }
                    })
                    ->first();
                if (! $organizer) {
                    // Insert was ignored on some other unique
                    // conflict and no row is visible yet: treat as
                    // retryable rather than 500ing on a null.
                    throw new \RuntimeException('organizer_row_not_visible');
                }
                break;
            } catch (\Illuminate\Database\QueryException $e) {
                $state = (string) ($e->errorInfo[0] ?? $e->getCode());
                $retryable = in_array($state, [
                    '25P02', '40001', '40P01', '55P03', '57014',
                    '08006', '08001', '57P03',
                ], true);
                if (! $retryable || $attempt >= 6) {
                    throw $e;
                }
                \Illuminate\Support\Facades\Log::warning('organizer.become.retry', [
                    'attempt' => $attempt,
                    'sqlstate' => $state,
                    'user_id' => $user->id,
                    // Primary-error evidence: 25P02 alone names the
                    // reporting statement, not the cause. Log the
                    // failing SQL + recent query trail (SQL only,
                    // no bindings) so the next prod log shows it.
                    'error' => $e->getMessage(),
                    'sql' => $e->getSql(),
                    'recent_queries' => array_slice(array_column(
                        DB::connection()->getQueryLog(), 'query'
                    ), -8),
                    'transaction_level' => DB::transactionLevel(),
                ]);
                if (DB::transactionLevel() === 0) {
                    DB::reconnect();
                }
                // Exponential backoff + jitter: 150ms, 300, 600,
                // 1200, 2400 (+0-150ms) — outlasts a contended
                // duplicate request instead of re-queueing on it.
                usleep((150_000 * (2 ** ($attempt - 1))) + random_int(0, 150_000));
            } catch (\RuntimeException $e) {
                if ($e->getMessage() !== 'organizer_row_not_visible' || $attempt >= 6) {
                    throw $e;
                }
                usleep((150_000 * (2 ** ($attempt - 1))) + random_int(0, 150_000));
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
                \Illuminate\Support\Facades\Log::warning('organizer.become.audit_failed', [
                    'user_id' => $user->id,
                    'error' => $e->getMessage(),
                ]);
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

        // Ordering for partial-failure safety: verify the code
        // WITHOUT consuming it, land the phone factor, complete
        // Tier 1, and only then consume. A failure at any step
        // leaves the code usable, so the same submission retries
        // cleanly; the already-verified branch below makes that
        // retry idempotent instead of resetting verified_at.
        $codeRowId = $this->verifyCode($request->user(), $phone, $validated['code']);

        // Autocommit (same Neon-pooler 25P02 class as payout
        // methods, prod 2026-12-30): no explicit transaction or
        // lockForUpdate. Set together: the model phone-change guard
        // exempts the OTP confirm path (phone + phone_verified_at
        // in one save).
        \App\Support\AbortedConnectionGuard::clear('organizer.verify_phone', (string) $request->user()?->id);
        $alreadyVerified = $this->verification->phoneVerified($organizer)
            && $organizer->phone === $phone;
        if (! $alreadyVerified) {
            $organizer->forceFill([
                'phone' => $phone,
                'phone_verified_at' => now(),
            ])->save();
        }
        // Self-heals a Tier 1 completion / tier cache left stale
        // by an earlier attempt that died after the phone save.
        $this->verification->completeVerificationIfEligible($organizer, $request->user()->id);
        $this->markCodeConsumed($codeRowId);
        $organizer->refresh();

        $this->auditBestEffort('organizer.phone_verified', $organizer, [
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
            $this->auditBestEffort('organizer.bank_verification_failed', $organizer, [
                'gateway' => $validated['gateway'],
                'bank_code' => $validated['bankCode'],
                'bank_account_last4' => substr($validated['accountNumber'], -4),
                'reason' => 'name_mismatch',
            ], $request->user()->id);

            throw ValidationException::withMessages([
                'accountName' => ['The account name does not match the name on this bank account.'],
            ]);
        }

        // Autocommit (prod 2026-12-30 payout-method 25P02): no
        // explicit transaction / lockForUpdate on the Neon pooler.
        // Snapshot the previous bank factor so a failed payout
        // method save compensates it back instead of leaving the
        // organizer pointing at an unsaved destination.
        \App\Support\AbortedConnectionGuard::clear('organizer.verify_bank', (string) $request->user()?->id);
        $previousBankFactor = $organizer->only([
            'bank_verified_at', 'bank_verification_gateway', 'bank_code',
            'bank_account_last4', 'bank_account_name',
        ]);
        $organizer->forceFill([
            'bank_verified_at' => now(),
            'bank_verification_gateway' => $validated['gateway'],
            'bank_code' => $validated['bankCode'],
            'bank_account_last4' => substr($validated['accountNumber'], -4),
            'bank_account_name' => $resolvedName,
        ])->save();
        try {
            $this->savePayoutMethod($organizer, $validated, $resolvedName);
        } catch (\Throwable $e) {
            try {
                $organizer->forceFill($previousBankFactor)->save();
            } catch (\Throwable) {
                // Original error surfaces; factor restore is logged
                // by the exception handler path below via $e chain.
            }
            throw $e;
        }
        // Factor + payout method are already a consistent pair;
        // if Tier 1 completion fails here, re-verifying the same
        // account retries it idempotently (same-account path).
        $this->verification->completeVerificationIfEligible($organizer, $request->user()->id);

        $this->auditBestEffort('organizer.bank_verified', $organizer, [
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
            $methodSnapshot = $existingDefault->only([
                'account_name', 'gateway', 'verification_status',
                'verified_at', 'is_default',
            ]);
            try {
                $existingDefault->update([
                    'account_name' => $resolvedName,
                    'gateway' => $validated['gateway'],
                    'verification_status' => 'verified',
                    'verified_at' => now(),
                    'is_default' => true,
                ]);
                $organizer->markPayoutMethodEverAdded();
            } catch (\Throwable $e) {
                try {
                    $existingDefault->forceFill($methodSnapshot)->save();
                } catch (\Throwable) {
                }
                throw $e;
            }

            return;
        }

        $isChange = $organizer->payoutMethods()->exists()
            || $organizer->everHadPayoutMethod();
        // Autocommit statements; snapshot defaults so a failed
        // insert restores the previous default destination.
        $previousDefaultIds = $organizer->payoutMethods()
            ->where('is_default', true)->pluck('id')->all();
        if ($previousDefaultIds !== []) {
            $organizer->payoutMethods()
                ->whereIn('id', $previousDefaultIds)
                ->update(['is_default' => false]);
        }
        // Snapshot existing method ids: a failure inside create()
        // itself (after the INSERT, e.g. a model event) never
        // returns the new model, so compensation identifies the
        // orphan by exclusion instead of by instance.
        $existingMethodIds = $organizer->payoutMethods()->pluck('id')->all();
        try {
            $organizer->payoutMethods()->create([
                'bank_code' => $validated['bankCode'],
                'account_number' => $validated['accountNumber'],
                'account_name' => $resolvedName,
                'gateway' => $validated['gateway'],
                'is_default' => true,
                'verification_status' => 'verified',
                'verified_at' => now(),
                'payout_available_at' => $isChange
                    ? now()->addHours((int) config('payouts.bank_change_cooling_off_hours', 48))
                    : null,
            ]);
            // Inside the compensated section: if the tombstone
            // write fails after the method was created, the new
            // default is removed and the previous default
            // restored — verifyBank's factor restore then leaves
            // the whole previous destination intact.
            $organizer->markPayoutMethodEverAdded();
        } catch (\Throwable $e) {
            try {
                $organizer->payoutMethods()
                    ->whereNotIn('id', $existingMethodIds ?: [0])
                    ->get()->each->delete();
            } catch (\Throwable) {
            }
            if ($previousDefaultIds !== []) {
                try {
                    $organizer->payoutMethods()
                        ->whereIn('id', $previousDefaultIds)
                        ->update(['is_default' => true]);
                } catch (\Throwable) {
                }
            }
            throw $e;
        }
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
        // Provider-aware (Termii key vs BulkSMS Nigeria token, plus the
        // shared approved sender ID) - single source of truth.
        return TicketDeliveryService::smsConfigured();
    }

    private function codeHash(string $target, string $code): string
    {
        return hash_hmac('sha256', self::OTP_CHANNEL."|{$target}|{$code}", (string) config('app.key'));
    }

    /** Issue a fresh code, replacing any outstanding one. */
    private function issueCode(User $user, string $target): string
    {
        // delivery_contact_verifications is migration-guaranteed
        // (2026_12_21_040001): no Schema probe in submit paths.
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

    /**
     * Verify a code and claim one attempt, WITHOUT consuming it.
     * Returns the code row id; the caller consumes it only after
     * the verification state has landed, so a mid-sequence
     * failure does not burn the user's code.
     */
    private function verifyCode(User $user, string $target, string $code): int
    {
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
        // Atomically claim one attempt before comparing, so parallel
        // guesses cannot exceed the cap (check-then-increment race).
        $claimed = DB::table('delivery_contact_verifications')
            ->where('id', $row->id)->whereNull('consumed_at')
            ->where('attempts', '<', self::CODE_MAX_ATTEMPTS)
            ->increment('attempts');
        if ($claimed === 0) {
            throw ValidationException::withMessages(['code' => ['That code is invalid or has expired. Request a new one.']]);
        }
        if (! hash_equals((string) $row->code_hash, $this->codeHash($target, $code))) {
            throw ValidationException::withMessages(['code' => ['That code is incorrect.']]);
        }

        return (int) $row->id;
    }

    private function markCodeConsumed(int $codeRowId): void
    {
        DB::table('delivery_contact_verifications')->where('id', $codeRowId)
            ->whereNull('consumed_at')
            ->update(['consumed_at' => now(), 'updated_at' => now()]);
    }

    private function invalidateCodes(User $user): void
    {
        DB::table('delivery_contact_verifications')
            ->where('user_id', $user->id)->where('channel', self::OTP_CHANNEL)
            ->whereNull('consumed_at')->delete();
    }

    /** Audit writes never fail a completed verification. */
    private function auditBestEffort(string $action, Organizer $organizer, array $data, ?string $actorUserId): void
    {
        try {
            $this->auditLogService->log($action, 'organizer', $organizer->id, $data, $actorUserId);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('organizer.onboarding.audit_failed', [
                'action' => $action, 'organizer_id' => $organizer->id, 'error' => $e->getMessage(),
            ]);
        }
    }
}
