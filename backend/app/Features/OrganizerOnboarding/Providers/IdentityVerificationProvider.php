<?php

namespace App\Features\OrganizerOnboarding\Providers;

/**
 * Provider adapter contract for Nigerian identity / KYB / AML checks
 * (Smile ID, Youverify, Prembly, Dojah, … behind one shape).
 *
 * Every method returns:
 *   status: passed|failed|manual_review|error
 *   reference: ?string   provider reference (safe to store/show)
 *   name: ?string        name the provider holds (compared, not stored raw
 *                        beyond business_name for KYB)
 *   name_match/dob_match: ?bool
 *   risk_level: low|medium|high|null
 *   result_code: string  stable machine code
 * Raw BVN/NIN/CAC/TIN values are inputs to the provider call only;
 * callers must never persist or log them.
 */
interface IdentityVerificationProvider
{
    public function name(): string;

    /** @param 'bvn'|'nin' $type */
    public function verifyIdentity(string $type, string $number, string $legalName, string $dateOfBirth): array;

    /** @param string[] $directors */
    public function verifyBusiness(string $cacNumber, string $tin, string $businessName, array $directors): array;

    /** @param string[] $names person/business names to screen */
    public function screenAml(array $names): array;
}
