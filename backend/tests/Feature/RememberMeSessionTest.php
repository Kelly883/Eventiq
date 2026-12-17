<?php

namespace Tests\Feature;

use App\Models\Session;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Tests\TestCase;

class RememberMeSessionTest extends TestCase
{
    use RefreshDatabase;

    private const PASSWORD = 'secret-password-123';

    private function makeUser(): User
    {
        return User::factory()->create([
            'passwordHash' => Hash::make(self::PASSWORD),
        ]);
    }

    public function test_login_without_remember_me_keeps_seven_day_session(): void
    {
        $user = $this->makeUser();

        $response = $this->postJson('/api/auth/login', [
            'email' => $user->email,
            'password' => self::PASSWORD,
        ]);

        $response->assertOk()->assertJsonPath('remember_me', false);
        $session = Session::where('userId', $user->id)->latest('createdAt')->first();
        $this->assertNotNull($session);
        $this->assertFalse((bool) $session->rememberMe);
        $this->assertTrue($session->expiresAt->between(now()->addDays(6), now()->addDays(8)));
    }

    public function test_login_with_remember_me_gets_thirty_day_session(): void
    {
        $user = $this->makeUser();

        $response = $this->postJson('/api/auth/login', [
            'email' => $user->email,
            'password' => self::PASSWORD,
            'remember_me' => true,
        ]);

        $response->assertOk()->assertJsonPath('remember_me', true);
        $session = Session::where('userId', $user->id)->latest('createdAt')->first();
        $this->assertNotNull($session);
        $this->assertTrue((bool) $session->rememberMe);
        $this->assertTrue($session->expiresAt->between(now()->addDays(29), now()->addDays(31)));
    }

    public function test_remember_me_must_be_boolean(): void
    {
        $user = $this->makeUser();

        $this->postJson('/api/auth/login', [
            'email' => $user->email,
            'password' => self::PASSWORD,
            'remember_me' => 'banana',
        ])->assertUnprocessable()->assertJsonValidationErrors('remember_me');
    }

    public function test_remember_me_session_survives_next_day_idle(): void
    {
        $user = $this->makeUser();
        $plainToken = 'test_token_' . Str::random(32);
        Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plainToken),
            'expiresAt' => now()->addDays(30),
            'lastActivityAt' => now()->subDay(),
            'rememberMe' => true,
        ]);

        $this->withHeaders(['Authorization' => 'Bearer ' . $plainToken])
            ->getJson('/api/auth/me')
            ->assertOk();
    }

    public function test_remember_me_session_still_idle_expires_after_seven_days(): void
    {
        $user = $this->makeUser();
        $plainToken = 'test_token_' . Str::random(32);
        Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plainToken),
            'expiresAt' => now()->addDays(30),
            'lastActivityAt' => now()->subDays(8),
            'rememberMe' => true,
        ]);

        $this->withHeaders(['Authorization' => 'Bearer ' . $plainToken])
            ->getJson('/api/auth/me')
            ->assertStatus(401);
    }

    public function test_plain_session_still_idle_expires_after_thirty_minutes(): void
    {
        $user = $this->makeUser();
        $plainToken = 'test_token_' . Str::random(32);
        Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plainToken),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now()->subMinutes(31),
            'rememberMe' => false,
        ]);

        $this->withHeaders(['Authorization' => 'Bearer ' . $plainToken])
            ->getJson('/api/auth/me')
            ->assertStatus(401);
    }

    public function test_logout_revokes_remember_me_session(): void
    {
        $user = $this->makeUser();
        $login = $this->postJson('/api/auth/login', [
            'email' => $user->email,
            'password' => self::PASSWORD,
            'remember_me' => true,
        ])->assertOk();
        $token = $login->json('token');

        $this->withHeaders(['Authorization' => 'Bearer ' . $token])
            ->postJson('/api/auth/logout')
            ->assertOk();

        $session = Session::where('userId', $user->id)->latest('createdAt')->first();
        $this->assertNotNull($session->revokedAt);

        $this->withHeaders(['Authorization' => 'Bearer ' . $token])
            ->getJson('/api/auth/me')
            ->assertStatus(401);
    }
}
