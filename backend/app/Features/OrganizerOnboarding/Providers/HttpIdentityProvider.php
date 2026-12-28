<?php

namespace App\Features\OrganizerOnboarding\Providers;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Generic HTTPS adapter for a licensed verification provider.
 * Configure KYC_PROVIDER=http, KYC_PROVIDER_BASE_URL, KYC_PROVIDER_API_KEY
 * and endpoint paths; map the vendor's JSON via the documented keys
 * (status/reference/name/name_match/dob_match/risk_level/result_code)
 * or a thin vendor proxy. Fail-closed: unconfigured, non-2xx, timeout
 * or unparseable responses return status=error, never a pass. Raw
 * numbers go only in the request body to the configured provider and
 * are never logged.
 */
class HttpIdentityProvider implements IdentityVerificationProvider
{
    public function name(): string
    {
        return (string) config('organizer.kyc.provider_name', 'http');
    }

    public function verifyIdentity(string $type, string $number, string $legalName, string $dateOfBirth): array
    {
        return $this->call('identity_path', [
            'type' => $type, 'number' => $number,
            'legal_name' => $legalName, 'date_of_birth' => $dateOfBirth,
        ]);
    }

    public function verifyBusiness(string $cacNumber, string $tin, string $businessName, array $directors): array
    {
        return $this->call('business_path', [
            'cac_number' => $cacNumber, 'tin' => $tin,
            'business_name' => $businessName, 'directors' => array_values($directors),
        ]);
    }

    public function screenAml(array $names): array
    {
        return $this->call('aml_path', ['names' => array_values($names)]);
    }

    private function call(string $pathKey, array $payload): array
    {
        $base = rtrim((string) config('organizer.kyc.provider_base_url', ''), '/');
        $key = (string) config('organizer.kyc.provider_api_key', '');
        $path = (string) config('organizer.kyc.'.$pathKey, '');
        if ($base === '' || $key === '' || $path === '' || ! str_starts_with($base, 'https://')) {
            return $this->error('provider_not_configured');
        }
        try {
            $response = Http::withToken($key)
                ->acceptJson()
                ->timeout((int) config('organizer.kyc.provider_timeout_seconds', 15))
                ->post($base.'/'.ltrim($path, '/'), $payload);
        } catch (\Throwable $e) {
            Log::warning('kyc.provider_error', ['provider' => $this->name(), 'error' => $e->getMessage()]);

            return $this->error('provider_unreachable');
        }
        $data = $response->json();
        if (! $response->successful() || ! is_array($data)) {
            Log::warning('kyc.provider_bad_response', [
                'provider' => $this->name(), 'http_status' => $response->status(),
            ]);

            return $this->error('provider_bad_response');
        }
        $status = strtolower((string) ($data['status'] ?? ''));
        $status = match ($status) {
            'passed', 'pass', 'verified', 'clear', 'success' => 'passed',
            'manual_review', 'review', 'pending_review' => 'manual_review',
            'failed', 'fail', 'rejected', 'hit', 'no_match' => 'failed',
            default => 'error',
        };

        return [
            'status' => $status,
            'reference' => isset($data['reference']) ? (string) $data['reference'] : null,
            'name' => isset($data['name']) ? (string) $data['name'] : null,
            'name_match' => array_key_exists('name_match', $data) ? (bool) $data['name_match'] : null,
            'dob_match' => array_key_exists('dob_match', $data) ? (bool) $data['dob_match'] : null,
            'risk_level' => isset($data['risk_level']) ? (string) $data['risk_level'] : null,
            'result_code' => (string) ($data['result_code'] ?? $status),
        ];
    }

    private function error(string $code): array
    {
        return [
            'status' => 'error', 'reference' => null, 'name' => null,
            'name_match' => null, 'dob_match' => null,
            'risk_level' => null, 'result_code' => $code,
        ];
    }
}
