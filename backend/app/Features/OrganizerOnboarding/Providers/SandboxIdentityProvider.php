<?php

namespace App\Features\OrganizerOnboarding\Providers;

/**
 * Deterministic sandbox adapter for local/staging/tests. It performs
 * NO external lookup and must never grant real-world verification:
 * OrganizerKycService refuses it in production unless
 * KYC_ALLOW_SANDBOX_IN_PRODUCTION is explicitly true.
 *
 * Sandbox rules (documented in docs/kyc-kyb/02-provider-setup.md):
 *  - all-zero / repeated-digit numbers fail;
 *  - numbers ending 9999 (identity) or CAC ending 9999 -> manual_review;
 *  - otherwise a well-formed number passes with the supplied name;
 *  - AML: names containing sanction/terror -> hit (failed, high),
 *    pep/politically -> manual_review (medium), config blocklist -> hit.
 */
class SandboxIdentityProvider implements IdentityVerificationProvider
{
    public function name(): string
    {
        return 'sandbox';
    }

    public function verifyIdentity(string $type, string $number, string $legalName, string $dateOfBirth): array
    {
        $digits = preg_replace('/\D/', '', $number) ?? '';
        if (! preg_match('/^\d{11}$/', $digits) || preg_match('/^(\d)\1{10}$/', $digits)) {
            return $this->result('failed', 'invalid_number');
        }
        if (str_ends_with($digits, '9999')) {
            return $this->result('manual_review', 'sandbox_manual_review', $legalName, true, true, 'medium');
        }

        return $this->result('passed', 'sandbox_passed', $legalName, true, true, 'low');
    }

    public function verifyBusiness(string $cacNumber, string $tin, string $businessName, array $directors): array
    {
        $cac = preg_replace('/\D/', '', $cacNumber) ?? '';
        $tinDigits = preg_replace('/\D/', '', $tin) ?? '';
        if (strlen($cac) < 6 || preg_match('/^0+$/', $cac)
            || strlen($tinDigits) < 8 || preg_match('/^0+$/', $tinDigits)) {
            return $this->result('failed', 'invalid_registration');
        }
        if (str_ends_with($cac, '9999')) {
            return $this->result('manual_review', 'sandbox_manual_review', $businessName, true, null, 'medium');
        }

        return $this->result('passed', 'sandbox_passed', $businessName, true, null, 'low');
    }

    public function screenAml(array $names): array
    {
        $blocklist = array_map(
            fn ($n) => mb_strtolower(trim((string) $n)),
            (array) config('organizer.kyc.aml_blocklist', [])
        );
        foreach ($names as $name) {
            $lower = mb_strtolower(trim((string) $name));
            if ($lower === '') {
                continue;
            }
            if (in_array($lower, $blocklist, true)
                || str_contains($lower, 'sanction') || str_contains($lower, 'terror')) {
                return $this->result('failed', 'aml_hit', null, null, null, 'high');
            }
            if (str_contains($lower, 'pep') || str_contains($lower, 'politically')) {
                return $this->result('manual_review', 'aml_pep_review', null, null, null, 'medium');
            }
        }

        return $this->result('passed', 'aml_clear', null, null, null, 'low');
    }

    private function result(string $status, string $code, ?string $name = null,
        ?bool $nameMatch = null, ?bool $dobMatch = null, ?string $risk = null): array
    {
        return [
            'status' => $status,
            'reference' => 'sbx_'.bin2hex(random_bytes(8)),
            'name' => $name,
            'name_match' => $nameMatch,
            'dob_match' => $dobMatch,
            'risk_level' => $risk,
            'result_code' => $code,
        ];
    }
}
