<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Models\AuditLog;
use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\Payouts\Support\Money;
use App\Models\ApiKey;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\VirusScanning\VirusScanner;
use App\Support\LikeSearch;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression tests for the backend hardening pass: removed
 * unauthenticated payment endpoints, fraud factory consistency,
 * LIKE escaping, mutating-route rate limiting, real compliance
 * reports, bounded GraphQL pagination, VirusTotal/broadcasting
 * config honesty, and sub-kobo rounding guards.
 */
class BackendHardeningTest extends TestCase
{
    use RefreshDatabase;

    private function makeAdmin(): User
    {
        $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $user = User::factory()->create();
        $user->roles()->attach($role);

        return $user;
    }

    // 2. Unauthenticated payment initialize/verify are gone.

    public function test_unauthenticated_payment_initialize_verify_routes_are_not_registered(): void
    {
        $uris = collect(Route::getRoutes())->map(fn ($r) => $r->uri())->all();

        foreach ([
            'api/payments/paystack/initialize',
            'api/payments/paystack/verify',
            'api/payments/flutterwave/initialize',
            'api/payments/flutterwave/verify',
        ] as $uri) {
            $this->assertNotContains($uri, $uris, "{$uri} must not be registered");
            $this->postJson('/' . $uri, ['email' => 'a@b.c', 'amount' => 100, 'reference' => 'x'])
                ->assertNotFound();
        }
    }

    // 1. Fraud factory derives risk_level from risk_score.

    public function test_fraud_factory_risk_level_always_matches_score(): void
    {
        foreach (FraudEvent::factory()->count(25)->make() as $event) {
            $this->assertSame(
                FraudEvent::riskLevelForScore((int) round((float) $event->risk_score)),
                $event->risk_level,
                "score {$event->risk_score} must derive its level"
            );
        }
    }

    // 3. LIKE escaping uses ESCAPE '!' (Postgres-safe).

    public function test_like_search_escapes_wildcards_with_bang(): void
    {
        $this->assertSame('%100!%!_!!%', LikeSearch::pattern('100%_!'));
        $this->assertSame("title LIKE ? ESCAPE '!'", LikeSearch::clause('title'));
    }

    // 4. Mutating routes get the generic api limiter; webhooks don't.

    public function test_mutating_route_without_own_throttle_gets_api_limiter(): void
    {
        RateLimiter::for('api', fn ($req) => Limit::perMinute(3)->by($req->user()?->id ?: $req->ip()));
        $user = User::factory()->create();

        // POST /api/favorites has no explicit throttle:* of its own.
        for ($i = 0; $i < 3; $i++) {
            $this->actingAs($user, 'sanctum')
                ->postJson('/api/favorites', ['event_id' => 999999])
                ->assertStatus(404); // event not found; request still counted
        }
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/favorites', ['event_id' => 999999])
            ->assertStatus(429);
    }

    public function test_payment_webhook_is_not_subject_to_api_limiter(): void
    {
        RateLimiter::for('api', fn ($req) => Limit::perMinute(1)->by($req->ip()));

        // Invalid signature -> 401 both times; never 429 from `api`.
        for ($i = 0; $i < 3; $i++) {
            $this->postJson('/api/webhooks/payment-provider', [
                'event' => 'charge.success',
                'data' => ['reference' => 'x'],
            ], ['x-paystack-signature' => 'invalid'])->assertStatus(401);
        }
    }

    public function test_sensitive_mutating_routes_have_named_throttles(): void
    {
        $byUri = [];
        foreach (Route::getRoutes() as $route) {
            $byUri[$route->uri() . '|' . implode(',', $route->methods())] = $route->gatherMiddleware();
        }
        $middlewareFor = function (string $uri, string $method) use ($byUri) {
            foreach ($byUri as $key => $middleware) {
                [$u, $methods] = explode('|', $key);
                if ($u === $uri && str_contains($methods, $method)) {
                    return implode(' ', array_filter($middleware, 'is_string'));
                }
            }

            return '';
        };

        $this->assertStringContainsString('throttle:checkout-create', $middlewareFor('api/checkout/create-payment-intent', 'POST'));
        $this->assertStringContainsString('throttle:venue-manual-check-in', $middlewareFor('api/venue/check-in', 'POST'));
        $this->assertStringContainsString('throttle:api', $middlewareFor('api/offline-sync/enqueue', 'POST'));
        $this->assertStringContainsString('throttle:developer-portal-create', $middlewareFor('api/organizer/api-keys', 'POST'));
        $this->assertStringContainsString('throttle:payment-method-write', $middlewareFor('api/organizer/payout-methods', 'POST'));
    }

    // 5. Compliance reports: generate persists + file, list real,
    //    download real CSV, admin-only, audited.

    public function test_compliance_report_generate_list_download_flow(): void
    {
        Storage::fake('local');
        $admin = $this->makeAdmin();

        $log = new AuditLog();
        $log->forceFill([
            'user_id' => $admin->id,
            'action' => 'user_login',
            'target_type' => 'user',
            'status' => 'success',
            'compliance_classification' => 'internal',
            'ip_address' => '127.0.0.1',
            'retention_date' => now()->addYears(7),
        ]);
        $log->save();

        $response = $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/compliance/reports/generate', [
                'reportCode' => 'access_audit',
                'filters' => [],
            ]);
        $response->assertOk()->assertJsonPath('status', 'ready');
        $id = $response->json('id');

        $generation = ComplianceReportGeneration::findOrFail($id);
        $this->assertNotEmpty($generation->result_location);
        Storage::disk('local')->assertExists($generation->result_location);

        $list = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/reports');
        $list->assertOk()
            ->assertJsonPath('reports.0.id', $id)
            ->assertJsonPath('reports.0.status', 'ready')
            ->assertJsonPath('reports.0.downloadable', true);
        $this->assertContains('access_audit', collect($list->json('definitions'))->pluck('code')->all());

        $download = $this->actingAs($admin, 'sanctum')
            ->get("/api/admin/compliance/reports/{$id}/download");
        $download->assertOk();
        $this->assertStringContainsString('text/csv', $download->headers->get('Content-Type'));
        $csv = $download->streamedContent() ?: file_get_contents($download->getFile()->getPathname());
        $this->assertStringContainsString('id,action,target_type', $csv);
        $this->assertStringContainsString('user_login', $csv);

        // Generation + download are audited.
        $this->assertTrue(AuditLog::where('action', 'compliance_report.queued')->exists());
        $this->assertTrue(AuditLog::where('action', 'compliance_report.downloaded')->exists());

        // Non-admin cannot list or download; unknown code rejected.
        $user = User::factory()->create();
        $this->actingAs($user, 'sanctum')->getJson('/api/admin/compliance/reports')->assertForbidden();
        $this->actingAs($user, 'sanctum')->get("/api/admin/compliance/reports/{$id}/download")->assertForbidden();
        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/compliance/reports/generate', ['reportCode' => 'nope', 'filters' => []])
            ->assertStatus(422);
    }

    // 6. GraphQL bounded pagination + config.

    public function test_graphql_list_queries_are_bounded(): void
    {
        $prefix = 'ek_hard_' . Str::random(8);
        $rawKey = $prefix . '|' . Str::random(32);
        $organizer = Organizer::factory()->create();
        ApiKey::factory()->for($organizer)->create([
            'key_prefix' => $prefix,
            'hashed_key' => Hash::make($rawKey),
            'key_hash_index' => hash('sha256', $rawKey),
            'scopes' => ['events:read', 'orders:read', 'tickets:read'],
        ]);
        $events = Event::factory()->count(5)->create(['organizer_id' => $organizer->id]);

        $page = $this->withToken($rawKey)
            ->postJson('/graphql', ['query' => '{ events(first: 2, page: 1) { id } }']);
        $page->assertOk();
        $this->assertCount(2, $page->json('data.events'));

        // Oversized `first` is clamped to the configured maximum.
        $this->assertSame(100, (int) config('graphql.pagination.max_page_size'));
        $all = $this->withToken($rawKey)
            ->postJson('/graphql', ['query' => '{ events(first: 100000) { id } }']);
        $all->assertOk();
        $this->assertLessThanOrEqual(100, count($all->json('data.events')));

        // Orders/tickets queries must also resolve successfully (rebing v10
        // no longer injects a Closure $getSelectFields argument).
        $order = Order::factory()->create(['event_id' => $events->first()->id]);
        $ticket = Ticket::factory()->create([
            'event_id' => $events->first()->id,
            'order_id' => $order->id,
        ]);

        $orders = $this->withToken($rawKey)
            ->postJson('/graphql', ['query' => '{ orders(first: 10, page: 1) { id } }']);
        $orders->assertOk();
        $this->assertNull($orders->json('errors'));
        $this->assertSame([(string) $order->id], array_map('strval', array_column($orders->json('data.orders'), 'id')));

        $tickets = $this->withToken($rawKey)
            ->postJson('/graphql', ['query' => '{ tickets(first: 10, page: 1) { id } }']);
        $tickets->assertOk();
        $this->assertNull($tickets->json('errors'));
        $this->assertSame([(string) $ticket->id], array_map('strval', array_column($tickets->json('data.tickets'), 'id')));
    }

    // 7. VirusTotal config + fail-closed; broadcasting honest default.

    public function test_virustotal_configured_but_failing_fails_closed(): void
    {
        $this->assertArrayHasKey('virustotal', config('services'));
        config(['services.virustotal.api_key' => 'test-key']);
        Http::fake(['*' => Http::response('boom', 500)]);

        $file = UploadedFile::fake()->image('banner.jpg');
        $result = (new VirusScanner())->scan($file);

        $this->assertSame('unavailable', $result->scannerEngine);
    }

    public function test_broadcasting_default_is_not_unconfigured_pusher(): void
    {
        if (empty(config('broadcasting.connections.pusher.key'))) {
            $this->assertNotSame('pusher', config('broadcasting.default'));
        } else {
            $this->assertContains(config('broadcasting.default'), ['pusher', 'log', 'null']);
        }
    }

    // 8. Sub-kobo rounding guard.

    public function test_money_rejects_sub_kobo_amounts(): void
    {
        $this->assertSame(1001, Money::toMinor('10.01'));
        $this->assertSame(1000, Money::toMinor(10));

        foreach (['10.005', 10.005, '0.001'] as $bad) {
            try {
                Money::toMinor($bad);
                $this->fail("sub-kobo amount {$bad} must be rejected");
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }

        // Price validation rejects >2dp at the boundary.
        $this->assertTrue(Validator::make(['price' => '10.005'], ['price' => ['numeric', 'decimal:0,2']])->fails());
        $this->assertFalse(Validator::make(['price' => '10.01'], ['price' => ['numeric', 'decimal:0,2']])->fails());
    }

    // 9. Backend .env.example carries correct names.

    public function test_env_example_has_correct_backend_names(): void
    {
        $example = file_get_contents(base_path('.env.example'));

        foreach (['VIRUSTOTAL_API_KEY=', 'BROADCAST_DRIVER=', 'PUSHER_APP_KEY=', 'GRAPHQL_MAX_PAGE_SIZE=', 'COMPLIANCE_REPORT_BATCH_SIZE='] as $name) {
            $this->assertStringContainsString($name, $example);
        }
        // Frontend vars do not belong in the backend example.
        $this->assertDoesNotMatchRegularExpression('/^VITE_[A-Z_]+=/m', $example);
    }
}
