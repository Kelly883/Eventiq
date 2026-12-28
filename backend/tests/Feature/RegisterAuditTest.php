<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class RegisterAuditTest extends TestCase
{
    use RefreshDatabase;

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Jane Doe',
            'email' => 'jane@example.test',
            'password' => 'secret123',
            'password_confirmation' => 'secret123',
            'terms_accepted' => true,
        ], $overrides);
    }

    public function test_register_requires_terms_acceptance(): void
    {
        $this->postJson('/api/auth/register', $this->payload(['terms_accepted' => false]))
            ->assertStatus(422)->assertJsonValidationErrors(['terms_accepted']);
        $this->assertSame(0, User::count());
    }

    public function test_register_requires_matching_password_confirmation(): void
    {
        $this->postJson('/api/auth/register', $this->payload(['password_confirmation' => 'different1']))
            ->assertStatus(422)->assertJsonValidationErrors(['password']);
        $this->assertSame(0, User::count());
    }

    public function test_register_rejects_password_over_bcrypt_72(): void
    {
        $long = str_repeat('x', 73);
        $this->postJson('/api/auth/register', $this->payload([
            'password' => $long, 'password_confirmation' => $long,
        ]))->assertStatus(422)->assertJsonValidationErrors(['password']);
    }

    public function test_register_trims_name_and_still_generic_for_duplicate(): void
    {
        $this->postJson('/api/auth/register', $this->payload(['name' => '  Jane Doe  ']))->assertOk();
        $this->assertDatabaseHas('users', ['name' => 'Jane Doe', 'email' => 'jane@example.test']);
        $dup = $this->postJson('/api/auth/register', $this->payload())->assertOk();
        $this->assertSame(1, User::count());
        $this->assertStringContainsString('If this email is not already registered', $dup->json('message'));
    }

    public function test_register_captcha_enforced_when_turnstile_enabled(): void
    {
        putenv('TURNSTILE_ENABLED=true');
        $_ENV['TURNSTILE_ENABLED'] = 'true';
        try {
            $this->postJson('/api/auth/register', $this->payload())
                ->assertStatus(422)->assertJsonValidationErrors(['captcha_token']);
            $this->assertSame(0, User::count());
        } finally {
            putenv('TURNSTILE_ENABLED=false');
            $_ENV['TURNSTILE_ENABLED'] = 'false';
        }
    }
}
