<?php
namespace Tests\Feature;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;
/** PRD 271: role/permission endpoint lockdown gaps. */
class SecurityStep271Test extends TestCase
{
    use RefreshDatabase;
    private User $admin;
    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin','superadmin','organizer','attendee','venue_staff'] as $n) {
            Role::firstOrCreate(['name'=>$n],['description'=>$n,'isSystemRole'=>true]);
        }
        $this->admin = $this->makeUser('admin');
    }
    private function makeUser(string $role): User
    {
        $u = User::factory()->create(['role'=>$role,'role_id'=>Role::where('name',$role)->value('id'),'status'=>'active','passwordHash'=>Hash::make('password123')]);
        $u->roles()->sync([Role::where('name',$role)->value('id')]);
        return $u;
    }
    public function test_invalid_role_filter_is_400_and_valid_roles_ok(): void
    {
        $this->actingAs($this->admin,'sanctum')->getJson('/api/admin/users/list?role=NoSuchRole')->assertStatus(400);
        $this->actingAs($this->admin,'sanctum')->getJson('/api/admin/users/list?role=Admin')->assertOk();
        $this->actingAs($this->admin,'sanctum')->getJson('/api/admin/users/list?role=venue_staff')->assertOk();
        $this->actingAs($this->admin,'sanctum')->getJson('/api/admin/users/list?limit=101')->assertStatus(400);
        $this->actingAs($this->admin,'sanctum')->getJson('/api/admin/users/list?page=0')->assertStatus(400);
    }
    public function test_audit_log_list_rate_limited_10_per_min(): void
    {
        for ($i=0;$i<10;$i++) $this->actingAs($this->admin,'sanctum')->getJson('/api/admin/audit-log/list')->assertOk();
        $this->actingAs($this->admin,'sanctum')->getJson('/api/admin/audit-log/list')->assertStatus(429);
    }
    public function test_failed_admin_access_is_logged(): void
    {
        $logFile = tempnam(sys_get_temp_dir(), 'audit271');
        config(['logging.channels.audit' => ['driver'=>'single','path'=>$logFile,'level'=>'debug']]);
        Log::forgetChannel('audit');
        $attendee = $this->makeUser('attendee');
        $this->actingAs($attendee,'sanctum')->getJson('/api/admin/users/list')->assertForbidden();
        $contents = file_get_contents($logFile);
        @unlink($logFile);
        $this->assertStringContainsString('admin_access_denied', $contents);
        $this->assertStringContainsString('api/admin/users/list', $contents);
    }
    public function test_unauthenticated_and_non_admin_rejected_on_all_four(): void
    {
        $attendee = $this->makeUser('attendee');
        $eps=[['GET','/api/admin/users/list'],['POST','/api/admin/roles/assign'],['POST','/api/admin/permissions/update'],['GET','/api/admin/audit-log/list']];
        foreach ($eps as [$m,$url]) $this->json($m,$url,[])->assertUnauthorized();
        foreach ($eps as [$m,$url]) $this->actingAs($attendee,'sanctum')->json($m,$url,[])->assertForbidden();
    }
}
