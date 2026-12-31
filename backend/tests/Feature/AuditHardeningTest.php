<?php

namespace Tests\Feature;

use App\Features\CheckIn\Models\AuditLog as CheckInAuditLog;
use App\Features\Compliance\Models\AuditLog as ComplianceAuditLog;
use App\Features\Compliance\Models\AuditLogTag;
use App\Features\Compliance\Services\AuditLogService;
use App\Models\AuditLog;
use App\Models\Role;
use App\Models\User;
use App\Support\AuditSanitizer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

class AuditHardeningTest extends TestCase
{
    use RefreshDatabase;


    /**
     * Application queries only: the aborted-connection guard
     * (registered globally and innermost in the api group) probes
     * with SAVEPOINT/RELEASE on Postgres inside the
     * RefreshDatabase transaction — a fixed 4 statements per
     * request regardless of row count (CI #841: 8 + 4 = 12).
     * Excluding the probe keeps the N+1 bound at full strength.
     */
    private function applicationQueryCount(): int
    {
        return count(array_filter(
            DB::getQueryLog(),
            // Schema introspection (audit insert's hasColumn probe)
            // is not an application query and differs per driver
            // (pragma/sqlite_master vs information_schema).
            fn (array $q) => ! preg_match(
                '/^(SAVEPOINT|RELEASE SAVEPOINT|SELECT pg_current_xact_id_if_assigned)'
                .'|pragma_table_xinfo|sqlite_master|information_schema|pg_catalog/i',
                trim($q['query'])
            )
        ));
    }

    private function makeAdmin(bool $super = false): User
    {
        $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $user = User::factory()->create();
        $user->roles()->attach($role);
        if ($super) {
            $user->forceFill(['role' => 'superadmin'])->save();
        }

        return $user->fresh();
    }

    /** Insert a legacy row bypassing write-time sanitization. */
    private function seedLegacyRow(array $overrides = []): string
    {
        $id = (string) Str::uuid();
        DB::table('audit_logs')->insert(array_merge([
            'id' => $id,
            'user_id' => null,
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => 'target-1',
            'target_name' => 'Target One',
            'status' => 'success',
            'compliance_classification' => 'internal',
            'ip_address' => '203.0.113.42',
            'source' => 'web',
            'description' => 'legacy row',
            'created_at' => now(),
            'updated_at' => now(),
        ], $overrides));

        return $id;
    }

    public function test_sanitizer_redacts_nested_secrets_and_masks_ips_and_emails(): void
    {
        $out = AuditSanitizer::sanitizeValue([
            'password' => 'hunter2',
            'nested' => [
                'api_token' => 'tok123',
                'twoFactorSecret' => 'abc',
                'Authorization' => 'Bearer xyz',
                'client_secret' => 'shh',
                'card_number' => '4242424242424242',
                'cvv' => '123',
                'session_id' => 'sess-abc-123',
                'keep' => 'visible',
                'email' => 'jane.doe@example.com',
                'ip_address' => '2001:db8:85a3::8a2e:370:7334',
                'forwarded_for' => '203.0.113.1, 10.0.0.1',
                'note' => 'contact jane.doe@example.com from 198.51.100.7',
            ],
        ]);

        $json = json_encode($out);
        foreach (['hunter2', 'tok123', 'Bearer xyz', 'shh', '4242424242424242', 'sess-abc-123', 'jane.doe@example.com', '198.51.100.7', '10.0.0.1'] as $secret) {
            $this->assertStringNotContainsString($secret, $json);
        }
        $this->assertSame('visible', $out['nested']['keep']);
        $this->assertSame('j***@example.com', $out['nested']['email']);
        $this->assertStringStartsWith('2001:xxxx', $out['nested']['ip_address']);
        $this->assertSame('203.xxx.xxx.xxx, 10.xxx.xxx.xxx', $out['nested']['forwarded_for']);
    }

    public function test_write_time_sanitization_and_service_params(): void
    {
        $admin = $this->makeAdmin();
        $this->actingAs($admin, 'sanctum');

        $log = app(AuditLogService::class)->log(
            'user_suspended', 'user', 'target-9',
            ['password' => 'hunter2', 'reason' => 'spam'],
            null, null, 'failure', 'confidential'
        );

        $this->assertNotNull($log);
        $this->assertSame($admin->id, $log->user_id); // from auth context
        $this->assertSame('failure', $log->status instanceof \BackedEnum ? $log->status->value : $log->status);
        $this->assertSame('confidential', $log->compliance_classification instanceof \BackedEnum
            ? $log->compliance_classification->value : $log->compliance_classification);
        $this->assertSame('[REDACTED]', $log->changed_fields['password']);
        $this->assertSame('spam', $log->changed_fields['reason']);
        $this->assertStringNotContainsString('hunter2', DB::table('audit_logs')->where('id', $log->id)->value('changed_fields'));

        // Invalid status/classification fall back instead of persisting junk.
        $log2 = app(AuditLogService::class)->log('user_login', 'user', 't', [], $admin->id, null, 'bogus', 'bogus');
        $this->assertSame('success', $log2->status instanceof \BackedEnum ? $log2->status->value : $log2->status);
    }

    public function test_compliance_endpoints_do_not_leak_legacy_secrets(): void
    {
        $id = $this->seedLegacyRow([
            'request_data' => json_encode(['password' => 'hunter2', 'nested' => ['api_token' => 'tok123']]),
            'response_data' => json_encode(['two_factor_secret' => 'totpsecret']),
            'changed_fields' => json_encode(['password' => ['old' => 'a', 'new' => 'hunter2']]),
            'geolocation' => json_encode(['ip_address' => '198.51.100.23', 'city' => 'Lagos']),
            'metadata' => json_encode(['sessionId' => 'sess123']),
        ]);
        $admin = $this->makeAdmin();

        $list = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/audit-logs');
        $list->assertOk();
        foreach (['hunter2', 'tok123', 'totpsecret', '198.51.100.23', 'sess123', '203.0.113.42'] as $secret) {
            $this->assertStringNotContainsString($secret, $list->getContent());
        }
        // List omits request/response payloads entirely.
        $this->assertNull($list->json('data.0.requestData'));
        $this->assertNull($list->json('data.0.responseData'));
        $this->assertSame('198.xxx.xxx.xxx', $list->json('data.0.geolocation.ip_address'));

        $detail = $this->actingAs($admin, 'sanctum')->getJson("/api/admin/compliance/audit-logs/{$id}");
        $detail->assertOk();
        foreach (['hunter2', 'tok123', 'totpsecret'] as $secret) {
            $this->assertStringNotContainsString($secret, $detail->getContent());
        }
        $this->assertSame('[REDACTED]', $detail->json('data.requestData.password'));
    }

    public function test_classification_gating_both_roles(): void
    {
        $this->seedLegacyRow(['action' => 'user_login', 'compliance_classification' => 'internal']);
        $restrictedId = $this->seedLegacyRow(['action' => 'role_assigned', 'compliance_classification' => 'restricted']);
        $this->seedLegacyRow(['action' => 'permission_granted', 'compliance_classification' => 'confidential']);

        $admin = $this->makeAdmin();
        $list = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/audit-logs');
        $list->assertOk();
        $this->assertCount(1, $list->json('data'));
        $this->assertSame(1, $list->json('summary.totalEvents')); // counts don't leak hidden rows

        $this->actingAs($admin, 'sanctum')
            ->getJson("/api/admin/compliance/audit-logs/{$restrictedId}")
            ->assertNotFound();

        $export = $this->actingAs($admin, 'sanctum')
            ->get('/api/admin/compliance/audit-logs/export?format=json');
        $this->assertStringNotContainsString('role_assigned', $export->streamedContent());

        $adminList = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/audit-logs');
        $adminList->assertOk();
        // Export above wrote its own internal audit row; restricted and
        // confidential rows must not appear.
        $actions = collect($adminList->json('data'))->pluck('action');
        $this->assertFalse($actions->contains('role_assigned'));
        $this->assertFalse($actions->contains('permission_granted'));

        $super = $this->makeAdmin(super: true);
        $superList = $this->actingAs($super, 'sanctum')->getJson('/api/admin/compliance/audit-logs');
        $superList->assertOk();
        $superActions = collect($superList->json('data'))->pluck('action');
        $this->assertTrue($superActions->contains('role_assigned'));
        $this->assertTrue($superActions->contains('permission_granted'));
        $this->actingAs($super, 'sanctum')
            ->getJson("/api/admin/compliance/audit-logs/{$restrictedId}")
            ->assertOk();
    }

    public function test_legacy_unknown_status_and_classification_do_not_poison_list(): void
    {
        $this->seedLegacyRow(['status' => 'legacy_status', 'compliance_classification' => 'internal']);
        $this->seedLegacyRow(['status' => 'success', 'compliance_classification' => 'legacy_class']);

        $admin = $this->makeAdmin();
        $list = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/audit-logs');
        $list->assertOk();
        $this->assertSame('legacy_status', $list->json('data.0.status'));

        // Unknown classification fails closed for regular admin, visible to superadmin.
        $super = $this->makeAdmin(super: true);
        $superList = $this->actingAs($super, 'sanctum')->getJson('/api/admin/compliance/audit-logs');
        $superList->assertOk();
        // 2 seeded rows + the first listing's own
        // compliance.audit_logs.listed audit row.
        $this->assertCount(3, $superList->json('data'));
        $this->assertContains('compliance.audit_logs.listed',
            array_column($superList->json('data'), 'action'));
        $this->assertContains('legacy_class',
            array_column($superList->json('data'), 'complianceClassification'));
    }

    public function test_filters_search_pending_tag_dates_and_export_alias(): void
    {
        $admin = $this->makeAdmin();
        $this->seedLegacyRow(['action' => 'refund_approved', 'target_type' => 'refund_request', 'status' => 'pending', 'description' => 'needle here']);
        $this->seedLegacyRow(['action' => 'user_login', 'target_type' => 'user', 'status' => 'success']);

        // snake_case target_type + search + pending all honored
        $r = $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?target_type=refund_request&status=pending&search=needle');
        $r->assertOk();
        $this->assertCount(1, $r->json('data'));

        // export alias canonicalization matches list behavior
        $export = $this->actingAs($admin, 'sanctum')
            ->get('/api/admin/compliance/audit-logs/export?format=json&action=refund.approved');
        $this->assertStringContainsString('refund_approved', $export->streamedContent());

        // bare-date end bound is inclusive of the whole day
        $today = now()->format('Y-m-d');
        $r = $this->actingAs($admin, 'sanctum')
            ->getJson("/api/admin/compliance/audit-logs?from={$today}&to={$today}");
        $r->assertOk();
        // 2 seeded rows + the export's own audit row, all today.
        $this->assertGreaterThanOrEqual(2, count($r->json('data')));

        // byTargetType alias
        $this->assertSame(0, ComplianceAuditLog::byTargetType('admin_setting')->count());
        $this->seedLegacyRow(['target_type' => 'setting']);
        $this->assertSame(1, ComplianceAuditLog::byTargetType('admin_setting')->count());
    }

    public function test_json_cap_is_real_and_keeps_no_raw_preview(): void
    {
        $big = ['password' => 'hunter2', 'blob' => str_repeat('x', 200_000)];
        $log = ComplianceAuditLog::create([
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => 't1',
            'changed_fields' => $big,
        ]);

        $stored = DB::table('audit_logs')->where('id', $log->id)->value('changed_fields');
        $this->assertLessThan(70_000, strlen($stored));
        $this->assertStringNotContainsString('hunter2', $stored);
        $decoded = json_decode($stored, true);
        $this->assertTrue($decoded['truncated']);
        $this->assertGreaterThan(200_000, $decoded['original_size_bytes']);
        $this->assertArrayNotHasKey('preview', $decoded);
    }

    public function test_backdating_via_mass_assignment_is_blocked(): void
    {
        $log = ComplianceAuditLog::create([
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => 't1',
            'created_at' => '2020-01-01 00:00:00',
            'updated_at' => '2020-01-01 00:00:00',
        ]);
        $this->assertTrue($log->created_at->isToday());

        $log2 = AuditLog::create([
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => 't1',
            'created_at' => '2020-01-01 00:00:00',
        ]);
        $this->assertTrue($log2->created_at->isToday());
    }

    public function test_list_query_count_is_bounded_with_and_without_snapshots(): void
    {
        $admin = $this->makeAdmin();
        for ($i = 0; $i < 20; $i++) {
            $this->seedLegacyRow(['target_name' => "Target {$i}"]);
        }

        DB::flushQueryLog();
        DB::enableQueryLog();
        $response = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/audit-logs?per_page=20');
        $queries = $this->applicationQueryCount();
        DB::disableQueryLog();

        $response->assertOk();
        $this->assertCount(20, $response->json('data'));
        // Bound includes the one constant audit-of-list insert;
        $this->assertLessThanOrEqual(9, $queries, "list used {$queries} queries for 20 rows");
    }

    public function test_legacy_target_names_resolve_grouped(): void
    {
        $admin = $this->makeAdmin();
        $target = User::factory()->create(['name' => 'Legacy Target']);
        for ($i = 0; $i < 5; $i++) {
            $this->seedLegacyRow(['target_id' => $target->id, 'target_name' => null]);
        }

        DB::flushQueryLog();
        DB::enableQueryLog();
        $response = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/audit-logs');
        $queries = $this->applicationQueryCount();
        DB::disableQueryLog();

        $response->assertOk();
        $this->assertSame('Legacy Target', $response->json('data.0.targetName'));
        $this->assertLessThanOrEqual(9, $queries, "legacy list used {$queries} queries");
    }

    public function test_tags_relation_scope_and_create(): void
    {
        $log = ComplianceAuditLog::create([
            'action' => 'user_login', 'target_type' => 'user', 'target_id' => 't1',
        ]);
        $tag = AuditLogTag::create(['audit_log_id' => $log->id, 'tag' => 'reviewed']);
        $this->assertNotNull($tag->id);
        $this->assertSame('reviewed', $log->tags()->first()->tag);
        $this->assertSame(1, ComplianceAuditLog::byTag('reviewed')->count());
        $this->assertSame(1, AuditLog::byTag('reviewed')->count());

        $admin = $this->makeAdmin();
        $r = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/audit-logs?tag=reviewed');
        $r->assertOk();
        $this->assertCount(1, $r->json('data'));
    }

    public function test_scrub_command_dry_run_and_real(): void
    {
        $target = User::factory()->create(['name' => 'Scrub Target']);
        $id = $this->seedLegacyRow([
            'target_id' => $target->id,
            'target_name' => null,
            'changed_fields' => json_encode(['password' => 'hunter2', 'keep' => 'yes']),
        ]);

        $this->artisan('audit:scrub-sensitive', ['--dry-run' => true, '--backfill-target-names' => true])
            ->assertSuccessful();
        $this->assertStringContainsString('hunter2', DB::table('audit_logs')->where('id', $id)->value('changed_fields'));

        $this->artisan('audit:scrub-sensitive', ['--backfill-target-names' => true])
            ->assertSuccessful();
        $row = DB::table('audit_logs')->where('id', $id)->first();
        $this->assertStringNotContainsString('hunter2', $row->changed_fields);
        $this->assertStringContainsString('yes', $row->changed_fields);
        $this->assertSame('Scrub Target', $row->target_name);

        // Immutability trigger restored after scrub.
        $this->expectException(\Illuminate\Database\QueryException::class);
        DB::table('audit_logs')->where('id', $id)->update(['description' => 'tamper']);
    }

    public function test_mask_sensitive_data_both_models(): void
    {
        $attrs = [
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => 't1',
            'ip_address' => '2001:db8::1',
            'changed_fields' => ['api_token' => 'tok123'],
            'geolocation' => ['ip_address' => '203.0.113.9'],
        ];
        foreach ([ComplianceAuditLog::create($attrs), AuditLog::create($attrs)] as $log) {
            $masked = $log->maskSensitiveData();
            $json = json_encode($masked);
            $this->assertStringNotContainsString('tok123', $json);
            $this->assertStringNotContainsString('203.0.113.9', $json);
            $this->assertStringStartsWith('2001:xxxx', $masked['ip_address']);
        }
    }

    public function test_recent_scope_excludes_future_and_orders_desc(): void
    {
        $this->seedLegacyRow(['action' => 'user_login', 'created_at' => now()->subDay(), 'updated_at' => now()->subDay()]);
        $this->seedLegacyRow(['action' => 'event_created', 'created_at' => now()->addDay(), 'updated_at' => now()->addDay()]);

        $recent = ComplianceAuditLog::recent(7)->get();
        $this->assertCount(1, $recent);
        $this->assertSame('user_login', $recent->first()->action instanceof \BackedEnum
            ? $recent->first()->action->value : $recent->first()->action);
    }

    public function test_checkin_by_event_scope_and_ticket_relation(): void
    {
        $log = CheckInAuditLog::create([
            'action' => 'check_in',
            'target_type' => 'ticket',
            'target_id' => 'ticket-uuid-1',
            'metadata' => ['event_id' => '42', 'client_mutation_id' => 'm1'],
        ]);

        $this->assertSame(1, CheckInAuditLog::byEvent('42')->count());
        $this->assertSame(0, CheckInAuditLog::byEvent('43')->count());
        $this->assertNull($log->ticket); // no such ticket; relation itself must not SQL-error
    }

    public function test_prune_respects_retention_date(): void
    {
        $expired = $this->seedLegacyRow(['retention_date' => now()->subDay()]);
        $kept = $this->seedLegacyRow(['retention_date' => now()->addDay()]);
        $legacyOld = $this->seedLegacyRow([
            'retention_date' => null,
            'created_at' => now()->subDays(400),
            'updated_at' => now()->subDays(400),
        ]);

        $this->artisan('audit:prune', ['--days' => 365])->assertSuccessful();

        $this->assertDatabaseMissing('audit_logs', ['id' => $expired]);
        $this->assertDatabaseMissing('audit_logs', ['id' => $legacyOld]);
        $this->assertDatabaseHas('audit_logs', ['id' => $kept]);
    }
}
