<?php

namespace App\Features\OrganizerOnboarding\Controllers;

use App\Features\Compliance\Services\AuditLogService;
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
    ) {
    }

    /** GET /api/admin/organizers?verificationStatus=&fraud_hold=&search=&page=&per_page= */
    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'verificationStatus' => ['nullable', 'string', 'in:verified,unverified'],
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
            'action' => ['required', 'string', 'in:revoke,fraud_hold,clear_fraud_hold'],
            'reason' => ['required', 'string', 'max:1000'],
        ]);
        $admin = $request->user();

        $organizer = DB::transaction(function () use ($id, $validated, $admin) {
            $organizer = Organizer::whereKey($id)->lockForUpdate()->firstOrFail();
            $before = [
                'verificationStatus' => $organizer->verificationStatus,
                'fraud_hold' => (bool) $organizer->fraud_hold,
            ];

            match ($validated['action']) {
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
                ])->save(),
                'fraud_hold' => $organizer->forceFill([
                    'fraud_hold' => true,
                    'fraud_hold_reason' => $validated['reason'],
                    'fraud_hold_at' => now(),
                    'fraud_hold_by' => $admin->id,
                ])->save(),
                'clear_fraud_hold' => $organizer->forceFill([
                    'fraud_hold' => false,
                    'fraud_hold_reason' => null,
                    'fraud_hold_at' => null,
                    'fraud_hold_by' => null,
                ])->save(),
            };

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

            return $organizer->fresh();
        });

        return response()->json([
            'message' => match ($validated['action']) {
                'revoke' => 'Organizer verification revoked. Phone and bank must be re-verified.',
                'fraud_hold' => 'Organizer placed on fraud hold. Settlements and payouts are blocked.',
                'clear_fraud_hold' => 'Fraud hold cleared.',
            },
            'organizer' => $this->row($organizer),
        ]);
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
            'payoutEligible' => $this->verification->payoutBlockReason($organizer) === null,
            'created_at' => $organizer->created_at?->toISO8601String(),
        ];
    }
}
