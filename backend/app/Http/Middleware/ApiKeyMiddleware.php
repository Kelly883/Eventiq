<?php

namespace App\Http\Middleware;

use App\Models\ApiKey;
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

        if (! $apiKey || ! $apiKey->organizer) {
            return $this->unauthorized();
        }

        $request->attributes->set('api_key', $apiKey);
        $request->attributes->set('api_key_scopes', $apiKey->scopes ?? []);
        $request->attributes->set('organizer', $apiKey->organizer);

        if ($this->isRateLimited($apiKey)) {
            return $this->rateLimited();
        }

        $apiKey->use($request->ip());

        return $next($request);
    }

    private function findMatchingKey(string $rawKey): ?ApiKey
    {
        // Hash index narrows the lookup; bcrypt verification decides.
        $apiKey = ApiKey::findByRawKey($rawKey);
        $apiKey?->loadMissing('organizer');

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
