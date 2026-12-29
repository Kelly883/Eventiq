<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

class AssignCorrelationId
{
    public const HEADER = 'X-Request-Id';

    public function handle(Request $request, Closure $next): Response
    {
        // Validate before reflecting into the response, log context
        // and audit records: an attacker-supplied id with CR/LF,
        // spaces or unbounded length is a log/header injection
        // vector. Accept UUIDs and common trace-id shapes only;
        // anything else is replaced, never echoed.
        $incoming = $request->headers->get(self::HEADER);
        $requestId = is_string($incoming)
            && preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/', $incoming) === 1
            ? $incoming
            : (string) Str::uuid();

        $request->headers->set(self::HEADER, $requestId);
        $request->attributes->set('request_id', $requestId);

        Log::withContext(['request_id' => $requestId]);

        /** @var Response $response */
        $response = $next($request);
        $response->headers->set(self::HEADER, $requestId);

        return $response;
    }
}
