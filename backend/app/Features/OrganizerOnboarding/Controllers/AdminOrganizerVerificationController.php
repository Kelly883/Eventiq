<?php

namespace App\Features\OrganizerOnboarding\Controllers;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Services\OrganizerKycService;
use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Http\Controllers\Controller;
use App\Models\Organizer;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Admin organizer verification console.
 *
 * fraud_hold is a safety action: a single admin applies it
 * immediately (no maker-checker), it is audited with a required
 * reason, and it blocks settlement generation + payout dispatch
 * until cleared. revoke resets the verified tier and both factors,
 * so the organizer must re-verify phone + bank from scratch.
 */
class AdminOrganizerVerificationController extends Controller
{
    public function __construct(
        private OrganizerVerificationService $verification,
        private AuditLogService $auditLogService,
        private OrganizerKycService $kyc,
    ) {
    }

    /** GET /api/admin/organizers?verificationStatus=&fraud_hold=&search=&page=&per_page= */
    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'verificationStatus' => ['nullable', 'string', 'in:verified,unverified'],
            'tier' => ['nullable', 'integer', 'min:0', 'max:3'],
            'aml_status' => ['nullable', 'string', 'in:not_screened,clear,review,hit'],
            'fraud_hold' => ['nullable', 'boolean'],
            'search' => ['nullable', 'string', 'max:255'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $query = Organizer::query()->with('user:id,name,email')->orderByDesc('created_at');
        if (($validated['verificationStatus'] ?? null) === 'verified') {
            $query->where('verificationStatus', 'verified');
        } elseif (($validated['verificationStatus'] ?? null) === 'unverified') {
            $query->where(function ($q) {
                $q->whereNull('verificationStatus')
                    ->orWhere('verificationStatus', '!=', 'verified');
            });
        }
        if (isset($validated['tier']) && \Illuminate\Support\Facades\Schema::hasColumn('organizers', 'verification_tier')) {
            $query->where('verification_tier', (int) $validated['tier']);
        }
        if (! empty($validated['aml_status']) && \Illuminate\Support\Facades\Schema::hasColumn('organizers', 'aml_status')) {
            $query->where('aml_status', $validated['aml_status']);
        }
        if (array_key_exists('fraud_hold', $validated) && $validated['fraud_hold'] !== null) {
            $query->where('fraud_hold', (bool) $validated['fraud_hold']);
        }
        if (! empty($validated['search'])) {
            $term = \App\Support\LikeSearch::pattern(strtolower(trim($validated['search'])));
            $query->where(function ($q) use ($term) {
                // Quoted camelCase identifier: unquoted folds to
                // displayname on Postgres and errors.
                $q->whereRaw('LOWER("displayName") LIKE ? ESCAPE \'!\'', [$term])
                    ->orWhereHas('user', fn ($u) => $u
                        ->whereRaw('LOWER(name) LIKE ? ESCAPE \'!\'', [$term])
                        ->orWhereRaw('LOWER(email) LIKE ? ESCAPE \'!\'', [$term]));
            });
        }

        $paginator = $query->paginate($validated['per_page'] ?? 25);

        // PII access audit (email + bank/identity last4 in rows),
        // matching admin users/tickets list auditing.
        try {
            $this->auditLogService->log('admin_organizers_viewed', 'organizer', $request->user()->id, [
                'search' => $validated['search'] ?? null,
                'result_count' => $paginator->total(),
            ], $request->user()->id);
        } catch (\Throwable) {
        }

        return response()->json([
            'data' => collect($paginator->items())->map(fn (Organizer $o) => $this->row($o))->all(),
            'meta' => [
                'current_page' => $paginator->currentPage(),
                'last_page' => $paginator->lastPage(),
                'per_page' => $paginator->perPage(),
                'total' => $paginator->total(),
            ],
        ]);
    }

    /**
     * POST /api/admin/organizers/{id}/verification
     * {action: revoke|fraud_hold|clear_fraud_hold, reason}
     */
    public function action(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate([
            'action' => ['required', 'string', 'in:revoke,fraud_hold,clear_fraud_hold,rescreen_aml,revoke_identity,revoke_kyb'],
            'reason' => ['required', 'string', 'max:1000'],
        ]);
        $admin = $request->user();

        // Self-dealing: an admin who is this organizer must not
        // clear their own fraud hold or rescreen their own AML —
        // a second admin decides. (Restrictive actions on oneself
        // stay allowed.)
        if (in_array($validated['action'], ['clear_fraud_hold', 'rescreen_aml'], true)) {
            $target = Organizer::findOrFail($id);
            if (self::isOwnOrganizer($admin->id, $target)) {
                return response()->json([
                    'message' => 'You cannot clear a fraud hold or rescreen AML for your own organizer account — a second admin must do it.',
                ], 403);
            }
        }

        if ($validated['action'] === 'rescreen_aml') {
            $target = Organizer::findOrFail($id);
            $outcome = $this->kyc->screenAml($target, array_filter([
                $target->business_name, $target->displayName,
            ]), $admin->id);
            $this->auditLogService->log('organizer.verification_rescreen_aml', 'organizer', $target->id, [
                'reason' => $validated['reason'], 'aml_status' => $outcome['status'],
            ], $admin->id);

            return response()->json([
                'message' => 'AML rescreen complete: '.$outcome['status'].'.',
                'organizer' => $this->row($target->fresh()),
            ]);
        }

        // Autocommit (Neon pooler 25P02 shape): one organizer
        // UPDATE, then audit + tier sync as own statements.
        \App\Support\AbortedConnectionGuard::clear('admin.organizer_verification_action', (string) $admin->id);
        $organizer = (function () use ($id, $validated, $admin) {
            $organizer = Organizer::whereKey($id)->firstOrFail();
            $before = [
                'verificationStatus' => $organizer->verificationStatus,
                'fraud_hold' => (bool) $organizer->fraud_hold,
            ];

            match ($validated['action']) {
                'rescreen_aml' => null, // handled before the transaction
                'revoke' => $organizer->forceFill([
                    'verificationStatus' => 'unverified',
                    'verified_at' => null,
                    'verification_method' => null,
                    // Full trust reset: both factors must be redone.
                    'phone_verified_at' => null,
                    'bank_verified_at' => null,
                    'bank_verification_gateway' => null,
                    'bank_code' => null,
                    'bank_account_last4' => null,
                    'bank_account_name' => null,
                    'kyc_status' => 'revoked', 'identity_verified_at' => null,
                    'identity_expires_at' => null, 'identity_hash' => null, 'identity_last4' => null,
                    'kyb_status' => 'revoked', 'kyb_verified_at' => null, 'kyb_expires_at' => null,
                ])->save(),
                'fraud_hold' => $organizer->forceFill([
                    'fraud_hold' => true,
                    'fraud_hold_reason' => $validated['reason'],
                    'fraud_hold_at' => now(),
                    'fraud_hold_by' => $admin->id,
                ])->save(),
                'revoke_identity' => $organizer->forceFill([
                    'kyc_status' => 'revoked', 'identity_type' => null,
                    'identity_last4' => null, 'identity_hash' => null,
                    'identity_provider' => null, 'identity_reference' => null,
                    'identity_verified_at' => null, 'identity_expires_at' => null,
                    // KYB sits on identity: revoking identity drops both.
                    'kyb_status' => 'revoked', 'kyb_verified_at' => null, 'kyb_expires_at' => null,
                ])->save(),
                'revoke_kyb' => $organizer->forceFill([
                    'kyb_status' => 'revoked', 'kyb_verified_at' => null, 'kyb_expires_at' => null,
                ])->save(),
                'clear_fraud_hold' => $organizer->forceFill([
                    'fraud_hold' => false,
                    'fraud_hold_reason' => null,
                    'fraud_hold_at' => null,
                    'fraud_hold_by' => null,
                ])->save(),
            };

            // Tier sync before audit, audit best-effort: an audit
            // failure must not 500 a landed action or strand a
            // stale tier cache.
            $this->verification->syncTier($organizer->fresh() ?? $organizer);
            try {
                $this->auditLogService->log(
                'organizer.verification_'.$validated['action'],
                'organizer',
                $organizer->id,
                [
                    'reason' => $validated['reason'],
                    'before' => $before,
                    'after' => [
                        'verificationStatus' => $organizer->verificationStatus,
                        'fraud_hold' => (bool) $organizer->fraud_hold,
                    ],
                ],
                $admin->id,
                );
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('admin.organizer_verification.audit_failed', [
                    'action' => $validated['action'], 'organizer_id' => $organizer->id,
                    'error' => $e->getMessage(),
                ]);
            }

            return $organizer->fresh();
        })();

        return response()->json([
            'message' => match ($validated['action']) {
                'revoke' => 'Organizer verification revoked. Phone and bank must be re-verified.',
                'fraud_hold' => 'Organizer placed on fraud hold. Settlements and payouts are blocked.',
                'clear_fraud_hold' => 'Fraud hold cleared.',
                'revoke_identity' => 'Identity verification revoked. Tier drops to 1 until re-verified.',
                'revoke_kyb' => 'Business verification revoked. Tier drops to 2 until re-verified.',
                default => 'Done.',
            },
            'organizer' => $this->row($organizer),
        ]);
    }

    /** GET /api/admin/organizers/verification-checks?status=manual_review&type= */
    public function checks(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'status' => ['nullable', 'string', 'in:pending,passed,failed,manual_review,error,rejected'],
            'type' => ['nullable', 'string', 'max:32'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);
        if (! \Illuminate\Support\Facades\Schema::hasTable('organizer_verification_checks')) {
            return response()->json(['data' => [], 'meta' => ['total' => 0]]);
        }
        $query = OrganizerVerificationCheck::query()
            ->with('organizer:id,displayName,email')
            ->when($validated['status'] ?? null, fn ($q, $v) => $q->where('status', $v))
            ->when($validated['type'] ?? null, fn ($q, $v) => $q->where('type', $v))
            ->orderByDesc('created_at');
        $paginator = $query->paginate($validated['per_page'] ?? 25);

        try {
            $this->auditLogService->log('admin_verification_checks_viewed', 'organizer', $request->user()->id, [
                'status' => $validated['status'] ?? null,
                'result_count' => $paginator->total(),
            ], $request->user()->id);
        } catch (\Throwable) {
        }

        return response()->json([
            'data' => collect($paginator->items())->map(fn ($c) => $c->toSafeArray() + [
                'organizerName' => $c->organizer?->displayName,
                'organizerEmail' => $c->organizer?->email,
            ])->all(),
            'meta' => [
                'current_page' => $paginator->currentPage(),
                'last_page' => $paginator->lastPage(),
                'per_page' => $paginator->perPage(),
                'total' => $paginator->total(),
            ],
        ]);
    }

    /** POST /api/admin/organizers/{id}/verification-checks/{checkId}/review */
    public function reviewCheck(Request $request, int $id, int $checkId): JsonResponse
    {
        $validated = $request->validate([
            'decision' => ['required', 'string', 'in:approve,reject'],
            'reason' => ['required', 'string', 'max:1000'],
        ]);
        $check = OrganizerVerificationCheck::whereKey($checkId)
            ->where('organizer_id', $id)->firstOrFail();
        // Self-dealing: never approve your own verification check.
        if ($validated['decision'] === 'approve') {
            $organizer = Organizer::findOrFail($id);
            if (self::isOwnOrganizer($request->user()->id, $organizer)) {
                return response()->json([
                    'message' => 'You cannot approve your own verification check — a second admin must review it.',
                ], 403);
            }
        }
        $reviewed = $this->kyc->reviewCheck(
            $check, $validated['decision'], $validated['reason'], $request->user()->id
        );

        return response()->json([
            'message' => 'Check '.$validated['decision'].'d.',
            'check' => $reviewed->toSafeArray(),
            'organizer' => $this->row(Organizer::findOrFail($id)),
        ]);
    }

    private static function isOwnOrganizer($userId, Organizer $organizer): bool
    {
        $ownerId = $organizer->user_id ?? $organizer->userId ?? null;

        return $ownerId !== null && (string) $ownerId === (string) $userId;
    }

    private function row(Organizer $organizer): array
    {
        return [
            'id' => $organizer->id,
            'user_id' => $organizer->user_id ?? $organizer->userId,
            'displayName' => $organizer->displayName,
            'email' => $organizer->relationLoaded('user') ? $organizer->user?->email : $organizer->email,
            'verificationStatus' => $this->verification->isVerified($organizer)
                ? 'verified' : 'unverified',
            'phoneVerified' => $this->verification->phoneVerified($organizer),
            'bankVerified' => $this->verification->bankVerified($organizer),
            'verifiedAt' => $organizer->verified_at?->toISO8601String(),
            'verificationMethod' => $organizer->verification_method,
            'bankAccountLast4' => $organizer->bank_account_last4,
            'fraud_hold' => (bool) $organizer->fraud_hold,
            'fraud_hold_reason' => $organizer->fraud_hold_reason,
            'fraud_hold_at' => $organizer->fraud_hold_at?->toISO8601String(),
            'tier' => $this->verification->tier($organizer),
            'kycStatus' => $organizer->kyc_status ?? 'not_started',
            'identityType' => $organizer->identity_type ?? null,
            'identityLast4' => $organizer->identity_last4 ?? null,
            'kybStatus' => $organizer->kyb_status ?? 'not_started',
            'businessName' => $organizer->business_name ?? null,
            'cacLast4' => $organizer->cac_last4 ?? null,
            'amlStatus' => $organizer->aml_status ?? 'not_screened',
            'amlRiskLevel' => $organizer->aml_risk_level ?? null,
            'payoutLimitMinor' => $this->verification->payoutLimitMinor($this->verification->tier($organizer)),
            'payoutEligible' => $this->verification->payoutBlockReason($organizer) === null,
            'created_at' => $organizer->created_at?->toISO8601String(),
        ];
    }
}
