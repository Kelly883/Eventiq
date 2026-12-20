<?php
namespace Tests\Feature;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;
/** PRD 296: accessibility/localization lockdown. Validation 422 (Laravel convention). */
class SecurityStep296Test extends TestCase
{
    use RefreshDatabase;
    private function mk(): User
    {
        $u = User::factory()->create(['role' => 'attendee', 'status' => 'active']);
        $u->roles()->attach(Role::firstOrCreate(['name' => 'attendee'], ['description' => 'attendee']));
        return $u;
    }
    public function test_auth_required_and_fake_token_rejected(): void
    {
        $this->getJson('/api/users/me/accessibility-preferences')->assertUnauthorized();
        $this->patchJson('/api/users/me/accessibility-preferences/update', ['fontSize' => 18])->assertUnauthorized();
        $this->getJson('/api/users/me/language-preferences')->assertUnauthorized();
        $this->patchJson('/api/users/me/language-preferences/update', ['language' => 'fr'])->assertUnauthorized();
        $this->withHeader('Authorization', 'Bearer fake-token-296')
            ->getJson('/api/users/me/accessibility-preferences')->assertUnauthorized();
        $this->withHeader('Authorization', 'Bearer fake-token-296')
            ->getJson('/api/users/me/language-preferences')->assertUnauthorized();
    }
    public function test_own_preferences_only(): void
    {
        $a = $this->mk(); $b = $this->mk();
        $this->actingAs($a, 'sanctum')->patchJson('/api/users/me/accessibility-preferences/update',
            ['fontSize' => 22])->assertOk();
        $this->actingAs($a, 'sanctum')->patchJson('/api/users/me/language-preferences/update',
            ['language' => 'fr'])->assertOk();
        // B sees B's defaults, never A's values; a smuggled user_id is rejected.
        $this->actingAs($b, 'sanctum')->getJson('/api/users/me/accessibility-preferences')
            ->assertOk()->assertJsonPath('fontSize', 16);
        $this->actingAs($b, 'sanctum')->getJson('/api/users/me/language-preferences')
            ->assertOk()->assertJsonPath('language', 'en');
        $this->actingAs($b, 'sanctum')->patchJson('/api/users/me/accessibility-preferences/update',
            ['fontSize' => 12, 'user_id' => $a->id])->assertStatus(422);
        $this->actingAs($b, 'sanctum')->patchJson('/api/users/me/language-preferences/update',
            ['language' => 'de', 'user_id' => $a->id])->assertStatus(422);
        $this->actingAs($a, 'sanctum')->getJson('/api/users/me/accessibility-preferences')
            ->assertJsonPath('fontSize', 22);
    }
    public function test_accessibility_range_validation(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        foreach ([5, 25, 16.5, true, 'big'] as $bad) {
            $u->patchJson('/api/users/me/accessibility-preferences/update', ['fontSize' => $bad])->assertStatus(422);
        }
        foreach ([0.9, 2.1, true] as $bad) {
            $u->patchJson('/api/users/me/accessibility-preferences/update', ['lineHeight' => $bad])->assertStatus(422);
        }
        $v = $this->actingAs($this->mk(), 'sanctum');
        $v->patchJson('/api/users/me/accessibility-preferences/update', ['letterSpacing' => -0.1])->assertStatus(422);
        $v->patchJson('/api/users/me/accessibility-preferences/update', ['letterSpacing' => 0.21])->assertStatus(422);
        $v->patchJson('/api/users/me/accessibility-preferences/update', ['wordSpacing' => 0.3])->assertStatus(422);
        $v->patchJson('/api/users/me/accessibility-preferences/update', ['colorBlindnessMode' => 'invalid'])->assertStatus(422);
        $v->patchJson('/api/users/me/accessibility-preferences/update', [
            'fontSize' => 12, 'lineHeight' => 2.0, 'letterSpacing' => 0.2,
            'wordSpacing' => 0, 'colorBlindnessMode' => 'protanopia',
        ])->assertOk()->assertJsonPath('fontSize', 12);
    }
    public function test_language_validation(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        $u->patchJson('/api/users/me/language-preferences/update', ['language' => 'xx'])->assertStatus(422);
        $u->patchJson('/api/users/me/language-preferences/update', ['dateFormat' => 'YYYY/MM/DD'])->assertStatus(422);
        $u->patchJson('/api/users/me/language-preferences/update', ['timeFormat' => 'military'])->assertStatus(422);
        $u->patchJson('/api/users/me/language-preferences/update', ['numberFormat' => 'space'])->assertStatus(422);
        $v = $this->actingAs($this->mk(), 'sanctum');
        $v->patchJson('/api/users/me/language-preferences/update', ['currency' => 'XXX'])->assertStatus(422);
        $v->patchJson('/api/users/me/language-preferences/update', ['currency' => 'US'])->assertStatus(422);
        // ZZ / QQ are not ISO 3166-1 alpha-2 codes; USA is alpha-3.
        $v->patchJson('/api/users/me/language-preferences/update', ['region' => 'ZZ'])->assertStatus(422);
        $v->patchJson('/api/users/me/language-preferences/update', ['region' => 'USA'])->assertStatus(422);
        $v->patchJson('/api/users/me/language-preferences/update', [
            'language' => 'en', 'region' => 'NG', 'currency' => 'NGN',
            'dateFormat' => 'DD/MM/YYYY', 'timeFormat' => '24-hour', 'numberFormat' => 'comma',
        ])->assertOk()->assertJsonPath('region', 'NG')->assertJsonPath('currency', 'NGN');
    }
    public function test_audit_logs_changed_fields_without_values(): void
    {
        $u = $this->mk();
        $this->actingAs($u, 'sanctum')->patchJson('/api/users/me/accessibility-preferences/update',
            ['fontSize' => 20, 'highContrast' => true])->assertOk();
        $this->actingAs($u, 'sanctum')->patchJson('/api/users/me/language-preferences/update',
            ['language' => 'es'])->assertOk();
        $rows = DB::table('audit_logs')->where('user_id', $u->id)->get()->keyBy('action');
        $acc = $rows['accessibility_preferences_updated'];
        $this->assertEqualsCanonicalizing(['font_size', 'high_contrast'],
            json_decode($acc->changed_fields, true));
        // Preference values must not be persisted in the audit payload.
        $this->assertStringNotContainsString('20', (string) $acc->request_data);
        $lang = $rows['language_preferences_updated'];
        $this->assertSame(['language'], json_decode($lang->changed_fields, true));
        $this->assertStringNotContainsString('es', (string) $lang->request_data);
    }
    public function test_get_rate_limits_are_per_endpoint(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        for ($i = 0; $i < 20; $i++) {
            $u->getJson('/api/users/me/accessibility-preferences')->assertOk();
        }
        $u->getJson('/api/users/me/accessibility-preferences')->assertStatus(429);
        // Language GET has its own 20/min bucket.
        $u->getJson('/api/users/me/language-preferences')->assertOk();
    }
    public function test_patch_rate_limits(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        for ($i = 0; $i < 10; $i++) {
            $u->patchJson('/api/users/me/accessibility-preferences/update', ['fontSize' => 16])->assertOk();
        }
        $u->patchJson('/api/users/me/accessibility-preferences/update', ['fontSize' => 16])->assertStatus(429);
        $v = $this->actingAs($this->mk(), 'sanctum');
        for ($i = 0; $i < 5; $i++) {
            $v->patchJson('/api/users/me/language-preferences/update', ['language' => 'en'])->assertOk();
        }
        $v->patchJson('/api/users/me/language-preferences/update', ['language' => 'en'])->assertStatus(429);
    }
}
