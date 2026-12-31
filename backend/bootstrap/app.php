<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;
use Rebing\GraphQL\GraphQLServiceProvider;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware) {
        // Trust proxies only when explicitly configured. When null
        // (default) no X-Forwarded-* is trusted, so rate limits keyed
        // by $request->ip() cannot be bypassed via header spoofing.
        //
        // '*' / 'REMOTE_ADDR' trust ONLY the immediate connecting peer
        // (Symfony substitutes REMOTE_ADDR): exactly one proxy hop.
        // Behind Render that means the client IP is the last
        // X-Forwarded-For entry Render appended, and any spoofed
        // entries a client prepended are ignored. Trusting '*' in
        // Symfony instead trusts the whole chain, so a rotating
        // spoofed X-Forwarded-For bypasses IP throttles/fraud checks
        // and falsifies audit attribution. Multi-hop setups
        // (e.g. Cloudflare in front of Render) must list the proxy
        // CIDRs explicitly instead.
        $trustedProxies = env('TRUSTED_PROXIES', null);
        if ($trustedProxies !== null && $trustedProxies !== '') {
            $proxies = array_map('trim', explode(',', (string) $trustedProxies));
            $proxies = array_map(
                fn (string $proxy) => $proxy === '*' ? 'REMOTE_ADDR' : $proxy,
                $proxies
            );
            $middleware->trustProxies(at: $proxies);
        }

        // Global CORS handling so the browser at localhost:3000 can reach the
        // backend at localhost:8000 for *all* API routes. Without this the
        // browser blocks responses that lack Access-Control-Allow-Origin, and
        // Sanctum's stateful cookie auth never gets a chance to run.
        // Clear inherited aborted-transaction state before ANY
        // auth/throttle/settings query on mutating API routes:
        // priority sorting runs BearerTokenAuth ahead of the api
        // group, so an api-group-only guard arrives too late for
        // a poisoned pooled connection (proven on Postgres by
        // AbortedConnectionGuardTest). The api-group instance
        // below clears again innermost, before the controller.
        $middleware->prepend(App\Http\Middleware\ClearAbortedConnectionState::class);
        $middleware->append(\Illuminate\Http\Middleware\HandleCors::class);
        $middleware->append(App\Http\Middleware\SecurityHeaders::class);

        // API consumers must always receive an authentication response, even
        // when their client does not send an Accept: application/json header.
        // Without this, Laravel attempts to redirect guests to a named web
        // "login" route, which this API-only auth flow does not define.
        $middleware->redirectGuestsTo(fn (Request $request) =>
            $request->is('api/*') ? null : route('login')
        );

        $middleware->append(App\Http\Middleware\AssignCorrelationId::class);

        // Sanctum stateful handling ONLY for requests from a configured
        // stateful frontend origin: EnsureFrontendRequestsAreStateful
        // conditionally adds EncryptCookies + StartSession + CSRF for
        // those. StartSession must NEVER run unconditionally here:
        // with the cookie session driver an unsigned/forged session
        // cookie payload (login_web_* = any user id) was accepted on
        // every API request and Sanctum's web guard authenticated it
        // (critical auth bypass, pentest 2026-12-29). Authentication
        // is bearer-token based (custom Session tokens + Sanctum
        // PATs, see config/sanctum.php guard=[]); no code path ever
        // establishes a web-guard session login.
        $middleware->api(append: [
            \Laravel\Sanctum\Http\Middleware\EnsureFrontendRequestsAreStateful::class,
            // platform.maintenance_mode: 503 for non-admins when on.
            App\Http\Middleware\MaintenanceMode::class,
            // Generic `api` limiter on every mutating route that does
            // not already carry its own throttle:* (webhooks/health
            // excluded inside the middleware).
            App\Http\Middleware\ThrottleMutatingApiRequests::class,
            // Clear an aborted-transaction connection state
            // inherited from upstream auth/throttle/settings
            // writes (or a pooled connection returned aborted)
            // before the controller runs: prod 25P02 500s on
            // become-organizer + create-event, 2026-12-27/28.
            // Last in the api group so it runs innermost.
            App\Http\Middleware\ClearAbortedConnectionState::class,
        ]);

        // Bearer auth must resolve the user before throttling, or
        // per-user rate limiters key by IP instead (throttle is in
        // the framework priority list; custom middleware is not).
        $middleware->prependToPriorityList(
            \Illuminate\Routing\Middleware\ThrottleRequests::class,
            App\Http\Middleware\BearerTokenAuth::class
        );
        // Same ordering for the mutating-route fallback throttler:
        // bearer auth resolves the user first, so `api` keys per user.
        $middleware->prependToPriorityList(
            \Illuminate\Routing\Middleware\ThrottleRequests::class,
            App\Http\Middleware\ThrottleMutatingApiRequests::class
        );

        $middleware->alias([
            'role' => App\Http\Middleware\CheckRole::class,
            'isAdmin' => App\Http\Middleware\IsAdmin::class,
            'api.key' => App\Http\Middleware\ApiKeyMiddleware::class,
            'bearer' => App\Http\Middleware\BearerTokenAuth::class,
            'bearer.optional' => App\Http\Middleware\OptionalBearer::class,
        ]);
    })
    ->withExceptions(function (Exceptions $exceptions) {
        // PRD 302/309: report unhandled exceptions to monitoring when
        // configured (SENTRY_DSN + sentry/sentry-laravel); a strict
        // no-op otherwise. Expected client errors are not reported.
        $exceptions->report(function (\Throwable $e) {
            $status = method_exists($e, 'getStatusCode') ? $e->getStatusCode() : 500;
            if ($status >= 500) {
                \App\Support\Monitoring::captureException($e);
            }
        });

        $exceptions->render(function (\Illuminate\Auth\AuthenticationException $e, $request) {
            if ($request->expectsJson() || $request->is('api/*')) {
                return response()->json(['message' => $e->getMessage()], 401);
            }
        });

        // Never leak stack traces for throttling, even when APP_DEBUG=true
        // (live curl previously dumped full trace). Always return a minimal JSON.
        $exceptions->render(function (\Illuminate\Http\Exceptions\ThrottleRequestsException $e, $request) {
            if ($request->is('api/*')) {
                // Preserve Retry-After headers from the original exception
                $headers = method_exists($e, 'getHeaders') ? $e->getHeaders() : [];
                return response()->json(['message' => 'Too Many Attempts.'], 429, $headers);
            }
        });

        // Validation: ensure api/* always returns JSON 422 even without Accept header
        // (otherwise Laravel redirects 302 to "/"). Keep 422 to match tests.
        // Use the exception's aggregated message so FormRequest custom
        // messages (e.g. ApiKey "cannot be granted") are preserved instead
        // of being flattened to a generic string.
        // Errors are undotted to nested structure so assertJsonPath('errors.ticketTiers.0.price') works
        // (Laravel's ValidationException stores flat keys like 'ticketTiers.0.price').
        $exceptions->render(function (\Illuminate\Validation\ValidationException $e, $request) {
            if ($request->is('api/*')) {
                return response()->json([
                    'message' => $e->getMessage(),
                    'errors' => \Illuminate\Support\Arr::undot($e->errors()),
                ], 422);
            }
        });

        // For any other unhandled exception on api/*, never expose trace in JSON
        // when debug is on; still log it server-side via the default logger.
        $exceptions->render(function (\Throwable $e, $request) {
            if ($request->is('api/*') && app()->hasDebugModeEnabled()) {
                // Let Laravel's default handler log, but strip trace from response
                // for 5xx. For 4xx we already handled above.
                if (! $e instanceof \Illuminate\Http\Exceptions\HttpResponseException
                    && ! $e instanceof \Symfony\Component\HttpKernel\Exception\HttpException) {
                    // Only intervene for 500-class to avoid double-handling
                    if (method_exists($e, 'getStatusCode') && $e->getStatusCode() < 500) {
                        return null;
                    }
                    return response()->json(['message' => 'Server Error'], 500);
                }
            }
        });
    })
    ->withProviders([
        GraphQLServiceProvider::class,
    ])
    ->create();
