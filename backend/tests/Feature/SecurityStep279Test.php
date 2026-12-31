<?php
namespace Tests\Feature;
use App\Models\AuditLog;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;
/** PRD 279: organizer profile lockdown. */
class SecurityStep279Test extends TestCase
{
    use RefreshDatabase;
    private function organizerUser(array $org = []): array
    {
        $role = Role::firstOrCreate(['name'=>'organizer']);
        $user = User::factory()->create(['role'=>'organizer','role_id'=>$role->id,'status'=>'active']);
        $organizer = Organizer::factory()->for($user)->create(array_merge([
            'isPublic'=>true,'emailPublic'=>false,'phonePublic'=>false,
            'email'=>'hidden@example.com','phone'=>'+2348000000000',
        ],$org));
        return [$user,$organizer];
    }
    public function test_public_profile_filters_private_fields_and_private_is_404(): void
    {
        [$owner, $organizer] = $this->organizerUser();
        $res = $this->getJson("/api/organizers/{$organizer->id}")->assertOk();
        $data = $res->json('data');
        $this->assertArrayNotHasKey('email',$data);
        $this->assertArrayNotHasKey('phone',$data);
        $this->assertArrayNotHasKey('emailPublic',$data);
        $this->assertArrayNotHasKey('phonePublic',$data);
        $this->assertArrayNotHasKey('notificationPreferences',$data);
        // Audit #53: emailPublic does not publish an unverified
        // profile email that differs from the account email.
        $organizer->update(['emailPublic'=>true]);
        $this->getJson("/api/organizers/{$organizer->id}")->assertOk()
            ->assertJsonMissingPath('data.email');
        $organizer->update(['email'=>$owner->email]);
        $this->getJson("/api/organizers/{$organizer->id}")->assertOk()
            ->assertJsonPath('data.email',$owner->email);
        [, $private] = $this->organizerUser(['isPublic'=>false]);
        $this->getJson("/api/organizers/{$private->id}")->assertNotFound();
        $this->getJson("/api/organizers/{$private->id}/events")->assertNotFound();
    }
    public function test_me_requires_auth_and_organizer_role(): void
    {
        $this->getJson('/api/organizers/me')->assertUnauthorized();
        $this->withHeader('Authorization','Bearer not-a-real-token')
            ->getJson('/api/organizers/me')->assertUnauthorized();
        $this->defaultHeaders = [];
        $role = Role::firstOrCreate(['name'=>'attendee']);
        $attendee = User::factory()->create(['role'=>'attendee','role_id'=>$role->id,'status'=>'active']);
        $this->actingAs($attendee,'sanctum')->getJson('/api/organizers/me')->assertForbidden();
        $this->actingAs($attendee,'sanctum')
            ->patchJson('/api/organizers/me/update',['displayName'=>'X'])->assertForbidden();
        $this->actingAs($attendee,'sanctum')
            ->postJson('/api/organizers/me/upload-avatar',[])->assertForbidden();
    }
    public function test_update_validation_and_audit_and_arbitrary_social_keys(): void
    {
        [$user,$organizer] = $this->organizerUser();
        $this->actingAs($user,'sanctum')->patchJson('/api/organizers/me/update',
            ['displayName'=>'','bio'=>str_repeat('a',501)])
            ->assertStatus(422)->assertJsonValidationErrors(['displayName','bio']);
        $this->actingAs($user,'sanctum')->patchJson('/api/organizers/me/update',
            ['website'=>'not-a-url'])->assertStatus(422);
        // Arbitrary socialLinks keys must not smuggle javascript: URLs
        // into the publicly returned profile.
        $this->actingAs($user,'sanctum')->patchJson('/api/organizers/me/update',
            ['socialLinks'=>['evil'=>'javascript:alert(1)']])->assertStatus(422);
        $this->actingAs($user,'sanctum')->patchJson('/api/organizers/me/update',
            ['brandingColors'=>['evil'=>'red;}</style><script>alert(1)</script>']])->assertStatus(422);
        $this->actingAs($user,'sanctum')->patchJson('/api/organizers/me/update',
            ['displayName'=>'Renamed Org'])->assertOk();
        $this->assertSame('Renamed Org',$organizer->fresh()->displayName);
        $this->assertTrue(AuditLog::where('action','profile_updated')
            ->where('target_id',(string)$organizer->id)->exists());
    }
    public function test_legacy_profile_alias_shares_update_rate_limit(): void
    {
        [$user] = $this->organizerUser();
        for ($i=0;$i<5;$i++) {
            $this->actingAs($user,'sanctum')->patchJson('/api/organizer/profile',
                ['displayName'=>"Org {$i}"])->assertOk();
        }
        $this->actingAs($user,'sanctum')->patchJson('/api/organizer/profile',
            ['displayName'=>'Org 6'])->assertStatus(429);
    }
    public function test_avatar_rejects_non_image_and_oversize(): void
    {
        Storage::fake('public');
        [$user] = $this->organizerUser();
        $this->actingAs($user,'sanctum')->post('/api/organizers/me/upload-avatar',[
            'avatar'=>UploadedFile::fake()->create('shell.php',10,'application/x-php'),
        ],['Accept'=>'application/json'])->assertStatus(422);
        $this->actingAs($user,'sanctum')->post('/api/organizers/me/upload-avatar',[
            'avatar'=>UploadedFile::fake()->image('big.jpg')->size(6144),
        ],['Accept'=>'application/json'])->assertStatus(413);
    }
}
