<?php

namespace App\Http\Middleware;

use App\Models\ApiKey;
use App\Models\AuditLog;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Symfony\Component\HttpFoundation\Response;

class ApiKeyMiddleware
{
    public function handle(Request $request, Closure $next): Response
    {
        $rawKey = $request->bearerToken();

        if (! is_string($rawKey) || trim($rawKey) === '') {
            return $this->unauthorized();
        }

        $apiKey = $this->findMatchingKey($rawKey);

        // Eligibility is re-checked on every use: a demoted /
        // suspended / must-rotate-password owner loses key access
        // immediately, not at next mint/rotate.
        if (! $apiKey || ! ApiKey::ownerEligible($apiKey->organizer)) {
            return $this->unauthorized();
        }

        $request->attributes->set('api_key', $apiKey);
        $request->attributes->set('api_key_scopes', $apiKey->scopes ?? []);
        $request->attributes->set('organizer', $apiKey->organizer);

        if ($this->isRateLimited($apiKey)) {
            $response = $this->rateLimited();
            $this->logApiCall($request, $apiKey, $response->getStatusCode());

            return $response;
        }

        $apiKey->use($request->ip());

        $response = $next($request);
        // Step 161: GET /developer/api-logs reads action='api_call' rows;
        // without this writer the logs tab was permanently empty.
        $this->logApiCall($request, $apiKey, $response->getStatusCode());

        return $response;
    }

    private function findMatchingKey(string $rawKey): ?ApiKey
    {
        // Hash index narrows the lookup; bcrypt verification decides.
        $apiKey = ApiKey::findByRawKey($rawKey);
        $apiKey?->loadMissing('organizer.user');

        return $apiKey;
    }

    private function isRateLimited(ApiKey $apiKey): bool
    {
        if (! $apiKey->rate_limit || ! $apiKey->rate_limit_period) {
            return false;
        }

        $windowSeconds = match ($apiKey->rate_limit_period) {
            'minute', 'minutes' => 60,
            'hour', 'hours' => 3600,
            'day', 'days' => 86400,
            'month', 'months' => 2592000,
            default => (int) $apiKey->rate_limit_period,
        };

        $key = "api_key_rate_limit:{$apiKey->id}:" . (int) (now()->timestamp / $windowSeconds);

        // Cache::increment ignores TTL; seed the bucket with expiry first
        // so windows actually roll over instead of accumulating forever.
        Cache::add($key, 0, $windowSeconds);
        $current = Cache::increment($key);

        return $apiKey->isRateLimited($current);
    }

    private function logApiCall(Request $request, ApiKey $apiKey, int $statusCode): void
    {
        try {
            // Savepoint-wrapped: audit failure must not poison
            // a caller transaction (25P02 class, prod 2026-12-28).
            \App\Support\SafeSavepoint::run('api_key.audit_log', fn () => AuditLog::create([
                'user_id' => $apiKey->organizer->user_id,
                'action' => 'api_call',
                'target_type' => ApiKey::class,
                'target_id' => $apiKey->id,
                'target_name' => $apiKey->name,
                'status' => $statusCode < 400 ? 'success' : 'failure',
                'source' => 'public_api',
                'ip_address' => $request->ip(),
                'compliance_classification' => 'internal',
                'retention_date' => now()->addYears(7),
                'metadata' => [
                    'method' => $request->method(),
                    'path' => '/'.$request->path(),
                    'status_code' => $statusCode,
                ],
            ]));
        } catch (\Throwable $e) {
            // Logging must never break the API response — but
            // log the primary; silent catches hide 25P02 causes.
            \Illuminate\Support\Facades\Log::warning('api_key.audit_log_failed', [
                'error' => $e->getMessage(),
                'class' => get_class($e),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);
        }
    }

    private function unauthorized(): Response
    {
        return response()->json([
            'message' => 'Unauthenticated. Invalid, revoked, or expired API key.',
        ], 401);
    }

    private function rateLimited(): Response
    {
        return response()->json([
            'message' => 'Rate limit exceeded. Try again later.',
        ], 429);
    }
}
