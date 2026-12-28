<?php

namespace App\Features\OrganizerOnboarding\Controllers;

use App\Features\OrganizerOnboarding\Services\OrganizerKycService;
use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Http\Controllers\Controller;
use App\Models\Organizer;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * Tier 2/3 self-service: BVN/NIN identity, CAC/TIN business (KYB).
 * Consent is mandatory; raw numbers are passed to the provider and
 * never stored/logged/echoed (responses carry status + tier only).
 */
class OrganizerKycController extends Controller
{
    public function __construct(
        private OrganizerKycService $kyc,
        private OrganizerVerificationService $verification,
    ) {
    }

    /** POST /api/organizers/me/verification/identity */
    public function identity(Request $request): JsonResponse
    {
        $organizer = $this->requireOrganizer($request);
        $validated = $request->validate([
            'type' => ['required', 'string', 'in:bvn,nin'],
            'number' => ['required', 'string', 'regex:/^\d{11}$/'],
            'legalName' => ['required', 'string', 'max:255'],
            'dateOfBirth' => ['required', 'date', 'before_or_equal:'.now()->subYears(18)->toDateString()],
            'consent' => ['required', 'accepted'],
        ], [
            'dateOfBirth.before_or_equal' => 'Organizers must be at least 18 years old.',
            'consent.accepted' => 'Consent is required to verify your identity with our provider.',
        ]);

        $outcome = $this->kyc->verifyIdentity(
            $organizer, $validated['type'], $validated['number'],
            trim($validated['legalName']), $validated['dateOfBirth'], $request->user()->id
        );

        return $this->outcomeResponse($organizer->fresh(), $outcome['status'], 'Identity');
    }

    /** POST /api/organizers/me/verification/business */
    public function business(Request $request): JsonResponse
    {
        $organizer = $this->requireOrganizer($request);
        $validated = $request->validate([
            'businessName' => ['required', 'string', 'max:255'],
            'businessType' => ['nullable', 'string', 'max:64'],
            'cacNumber' => ['required', 'string', 'max:32', 'regex:/^(RC)?\d{6,12}$/i'],
            'tin' => ['required', 'string', 'regex:/^\d{8,14}$/'],
            'registeredAddress' => ['nullable', 'string', 'max:500'],
            'directors' => ['nullable', 'array', 'max:5'],
            'directors.*' => ['string', 'max:255'],
            'consent' => ['required', 'accepted'],
        ], [
            'consent.accepted' => 'Consent is required to verify your business with our provider.',
        ]);

        $outcome = $this->kyc->verifyBusiness($organizer, $validated, $request->user()->id);

        return $this->outcomeResponse($organizer->fresh(), $outcome['status'], 'Business');
    }

    private function outcomeResponse(Organizer $organizer, string $status, string $label): JsonResponse
    {
        $payload = $this->verification->statusPayload($organizer);
        if ($status === 'passed') {
            return response()->json([
                'message' => $label.' verified. You are now Tier '.$payload['tier'].'.',
            ] + $payload);
        }
        if ($status === 'manual_review') {
            return response()->json([
                'message' => $label.' verification needs manual review by the EventIQ team. '
                    .'Payouts continue at your current tier meanwhile.',
                'reviewStatus' => 'manual_review',
            ] + $payload, 202);
        }
        if ($status === 'error') {
            return response()->json([
                'error' => 'kyc_provider_unavailable',
                'message' => 'Verification is temporarily unavailable. Please try again later.',
            ] + $payload, 503);
        }
        throw ValidationException::withMessages([
            'number' => [$label.' verification failed. Check the details match your official records and try again.'],
        ]);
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
}
