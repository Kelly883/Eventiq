<?php

namespace App\Features\ApiKeys\Services;

use App\Models\ApiKey;
use App\Models\Organizer;

/** Canonical key format "{prefix}|{secret}"; raw key shown exactly once. */
class ApiKeyService
{
    /** @return array{model: ApiKey, raw_key: string} */
    public function generate(Organizer $organizer, string $name, array $scopes = [], ?\DateTimeInterface $expiresAt = null, ?int $rateLimit = null, ?string $rateLimitPeriod = null): array
    {
        [$model, $rawKey] = ApiKey::createKey(
            $name,
            (string) $organizer->id,
            $scopes,
            $expiresAt,
            $rateLimit ?? 100,
            $rateLimitPeriod ?? 'minute',
        );

        return ['model' => $model, 'raw_key' => $rawKey];
    }

    /** @return array{model: ApiKey, raw_key: string} */
    public function rotate(ApiKey $apiKey): array
    {
        [$model, $rawKey] = $apiKey->rotate();

        return ['model' => $model, 'raw_key' => $rawKey];
    }

    public function revoke(ApiKey $apiKey): void
    {
        $apiKey->revoke();
    }
}
