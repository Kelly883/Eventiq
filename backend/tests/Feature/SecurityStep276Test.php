<?php
namespace Tests\Feature;
use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;
/** PRD 276: email template endpoint lockdown. */
class SecurityStep276Test extends TestCase
{
    use RefreshDatabase;
    private User $admin; private User $attendee;
    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        $role = Role::firstOrCreate(['name'=>'admin'],['description'=>'Administrator','isSystemRole'=>true]);
        $this->admin = User::factory()->create(['role'=>'admin','status'=>'active']);
        $this->admin->roles()->attach($role);
        $this->attendee = User::factory()->create(['role'=>'attendee','status'=>'active']);
    }
    private function template(): EmailTemplate
    {
        return EmailTemplate::create(['name'=>'T','type'=>'welcome','subject'=>'Hi',
            'html_body'=>'<p>Hello</p>','is_active'=>true,'variables'=>[]]);
    }
    public function test_all_six_endpoints_reject_unauthenticated_and_non_admin(): void
    {
        $t = $this->template();
        $calls = [
            ['getJson','/api/admin/email-templates',[]],
            ['getJson',"/api/admin/email-templates/{$t->id}",[]],
            ['postJson','/api/admin/email-templates',['name'=>'x']],
            ['patchJson',"/api/admin/email-templates/{$t->id}",['name'=>'x']],
            ['deleteJson',"/api/admin/email-templates/{$t->id}",[]],
            ['postJson','/api/admin/email-templates/send-test',['template_id'=>$t->id,'recipient_email'=>'a@b.co']],
        ];
        foreach ($calls as [$m,$url,$payload]) {
            $this->$m($url,$payload)->assertUnauthorized();
        }
        foreach ($calls as [$m,$url,$payload]) {
            $this->actingAs($this->attendee,'sanctum')->$m($url,$payload)->assertForbidden();
        }
    }
    public function test_html_and_mjml_bodies_are_sanitized_before_storage(): void
    {
        $this->actingAs($this->admin,'sanctum')->postJson('/api/admin/email-templates',[
            'name'=>'Xss','type'=>'xss_probe','subject'=>'S',
            'html_body'=>'<p onclick="evil()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>',
        ])->assertCreated();
        $html = EmailTemplate::where('type','xss_probe')->firstOrFail();
        $this->assertStringNotContainsString('<script', $html->html_body);
        $this->assertStringNotContainsString('onclick', $html->html_body);
        $this->assertStringNotContainsString('javascript:', $html->html_body);

        $this->actingAs($this->admin,'sanctum')->postJson('/api/admin/email-templates',[
            'name'=>'Mjml','type'=>'mjml_probe','subject'=>'S',
            'mjml_body'=>'<mjml><mj-body><mj-section><mj-column>'
                .'<mj-text onclick="evil()">Hello {{name}}</mj-text>'
                .'<mj-raw><script>alert(1)</script></mj-raw>'
                .'<mj-button href="javascript:alert(1)">Go</mj-button>'
                .'</mj-column></mj-section></mj-body></mjml>',
        ])->assertCreated();
        $mjml = EmailTemplate::where('type','mjml_probe')->firstOrFail();
        $this->assertStringNotContainsString('<script', (string) $mjml->mjml_body);
        $this->assertStringNotContainsString('onclick', (string) $mjml->mjml_body);
        $this->assertStringNotContainsString('javascript:', (string) $mjml->mjml_body);
        $this->assertStringNotContainsString('<script', (string) $mjml->html_body);
        // Legit MJML + placeholders survive for the editor round-trip.
        $this->assertStringContainsString('<mj-text', (string) $mjml->mjml_body);
        $this->assertStringContainsString('{{name}}', (string) $mjml->mjml_body);
    }
    public function test_empty_name_type_subject_rejected_422(): void
    {
        foreach (['name','type','subject'] as $field) {
            $payload = ['name'=>'N','type'=>'probe_'.$field,'subject'=>'S','html_body'=>'<p>x</p>'];
            $payload[$field] = '   ';
            $this->actingAs($this->admin,'sanctum')
                ->postJson('/api/admin/email-templates',$payload)
                ->assertStatus(422)->assertJsonValidationErrors($field);
        }
    }
    public function test_send_test_rate_limited_5_per_minute(): void
    {
        $t = $this->template();
        for ($i=0;$i<5;$i++) {
            $this->actingAs($this->admin,'sanctum')
                ->postJson('/api/admin/email-templates/send-test',[
                    'template_id'=>$t->id,'recipient_email'=>"u{$i}@example.com",
                    'idempotency_key'=>"k{$i}",
                ])->assertOk();
        }
        $this->actingAs($this->admin,'sanctum')
            ->postJson('/api/admin/email-templates/send-test',[
                'template_id'=>$t->id,'recipient_email'=>'u9@example.com','idempotency_key'=>'k9',
            ])->assertStatus(429);
    }
}
