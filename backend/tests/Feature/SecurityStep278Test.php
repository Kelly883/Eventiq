<?php
namespace Tests\Feature;
use App\Models\AuditLog;
use App\Models\Session;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Tests\TestCase;
/** PRD 278: authentication lockdown (audit trail + anti-enumeration). */
class SecurityStep278Test extends TestCase
{
    use RefreshDatabase;
    private function user(): User
    {
        return User::factory()->create(['email'=>'sec278@example.com','status'=>'active',
            'passwordHash'=>Hash::make('correct-horse-9')]);
    }
    public function test_login_success_and_failure_are_audited_without_secrets(): void
    {
        $user = $this->user();
        $this->postJson('/api/auth/login',['email'=>'sec278@example.com','password'=>'wrong-pass'])
            ->assertUnauthorized()->assertJson(['message'=>'Invalid email or password']);
        $this->postJson('/api/auth/login',['email'=>'ghost@example.com','password'=>'wrong-pass'])
            ->assertUnauthorized()->assertJson(['message'=>'Invalid email or password']);
        $ok = $this->postJson('/api/auth/login',['email'=>'sec278@example.com','password'=>'correct-horse-9'])
            ->assertOk();
        $token = $ok->json('token');
        $this->assertTrue(AuditLog::where('action','auth.login_failed')
            ->where('user_id',$user->id)->whereNotNull('ip_address')->exists());
        $this->assertTrue(AuditLog::where('action','auth.login_succeeded')
            ->where('user_id',$user->id)->exists());
        // Session token stored hashed only; audit rows carry no secrets.
        $this->assertDatabaseMissing('sessions',['token'=>$token]);
        foreach (AuditLog::all() as $log) {
            $blob = json_encode([$log->metadata,$log->request_data,$log->description]);
            $this->assertStringNotContainsString('correct-horse-9',(string)$blob);
            $this->assertStringNotContainsString('wrong-pass',(string)$blob);
            $this->assertStringNotContainsString($token,(string)$blob);
        }
        // Logout revokes the session and is audited.
        $this->withHeader('Authorization',"Bearer {$token}")
            ->postJson('/api/auth/logout')->assertOk();
        $this->assertNotNull(Session::where('userId',$user->id)->first()->revokedAt);
        $this->assertTrue(AuditLog::where('action','auth.logout')
            ->where('user_id',$user->id)->exists());
    }
    public function test_register_forgot_reset_audited_and_enumeration_safe(): void
    {
        Notification::fake();
        $fresh = $this->postJson('/api/auth/register',['name'=>'New User','email'=>'new278@example.com',
            'password'=>'long-enough-1','password_confirmation'=>'long-enough-1','terms_accepted'=>true])->assertOk();
        $user = User::where('email','new278@example.com')->firstOrFail();
        $this->assertTrue(AuditLog::where('action','auth.registered')
            ->where('user_id',$user->id)->exists());
        // Duplicate register: identical generic response (anti-enumeration
        // deviation from PRD 409, kept deliberately).
        $dup = $this->postJson('/api/auth/register',['name'=>'New User','email'=>'new278@example.com',
            'password'=>'long-enough-1','password_confirmation'=>'long-enough-1','terms_accepted'=>true])->assertOk();
        $this->assertSame($fresh->json('message'), $dup->json('message'));
        $known = $this->postJson('/api/auth/forgot-password',['email'=>'new278@example.com'])->assertOk();
        $unknown = $this->postJson('/api/auth/forgot-password',['email'=>'ghost@example.com'])->assertOk();
        $this->assertSame($known->json('message'), $unknown->json('message'));
        $this->assertTrue(AuditLog::where('action','auth.password_reset_requested')
            ->where('user_id',$user->id)->exists());
    }
    public function test_validation_minimums(): void
    {
        $this->postJson('/api/auth/register',['name'=>'A','email'=>'x@example.com',
            'password'=>'long-enough-1'])->assertStatus(422)->assertJsonValidationErrors('name');
        $this->postJson('/api/auth/register',['name'=>'Ab','email'=>'not-an-email',
            'password'=>'long-enough-1'])->assertStatus(422)->assertJsonValidationErrors('email');
        $this->postJson('/api/auth/register',['name'=>'Ab','email'=>'x@example.com',
            'password'=>'short'])->assertStatus(422)->assertJsonValidationErrors('password');
    }
}
