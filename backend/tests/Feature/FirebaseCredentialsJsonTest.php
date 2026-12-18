<?php

namespace Tests\Feature;

use Kreait\Firebase\Contract\Messaging;
use Tests\TestCase;

class FirebaseCredentialsJsonTest extends TestCase
{
    private function resolveMessaging(): mixed
    {
        $this->app->forgetInstance(Messaging::class);

        return $this->app->make(Messaging::class);
    }

    private function fakeServiceAccountJson(): string
    {
        $key = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
        openssl_pkey_export($key, $privateKey);

        return json_encode([
            'type' => 'service_account',
            'project_id' => 'eventiq-test',
            'private_key_id' => 'test-key-id',
            'private_key' => $privateKey,
            'client_email' => 'firebase-adminsdk@eventiq-test.iam.gserviceaccount.com',
            'client_id' => '1234567890',
            'auth_uri' => 'https://accounts.google.com/o/oauth2/auth',
            'token_uri' => 'https://oauth2.googleapis.com/token',
        ]);
    }

    public function test_raw_json_env_credentials_resolve_messaging(): void
    {
        config(['firebase.credentials_json' => $this->fakeServiceAccountJson()]);

        $this->assertInstanceOf(Messaging::class, $this->resolveMessaging());
    }

    public function test_base64_json_env_credentials_resolve_messaging(): void
    {
        config(['firebase.credentials_json' => base64_encode($this->fakeServiceAccountJson())]);

        $this->assertInstanceOf(Messaging::class, $this->resolveMessaging());
    }

    public function test_invalid_json_env_credentials_resolve_to_null_not_exception(): void
    {
        config(['firebase.credentials_json' => 'not-json-at-all{']);

        $this->assertNull($this->resolveMessaging());
    }

    public function test_non_service_account_json_resolves_to_null(): void
    {
        config(['firebase.credentials_json' => json_encode(['type' => 'authorized_user'])]);

        $this->assertNull($this->resolveMessaging());
    }
}
