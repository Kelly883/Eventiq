<?php

namespace App\Providers;

use Illuminate\Support\ServiceProvider;
use Illuminate\Support\Facades\Log;
use Kreait\Firebase\Contract\Messaging;
use Kreait\Firebase\Factory;

class FirebaseServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(Messaging::class, function () {
            // Preferred in production (Render etc.): the whole service
            // account JSON in one secret env var — no file to ship.
            // Accepts raw JSON or base64-encoded JSON (dashboards that
            // mangle multiline values). Never log any part of it.
            $credentialsJson = config('firebase.credentials_json');
            if (is_string($credentialsJson) && trim($credentialsJson) !== '') {
                $decoded = $this->decodeCredentialsJson($credentialsJson);
                if ($decoded === null) {
                    Log::warning(
                        'FirebaseServiceProvider: FIREBASE_CREDENTIALS_JSON is set but is not valid '.
                        'service-account JSON - push notifications will not be sent until this is fixed.'
                    );

                    return null;
                }

                return (new Factory)->withServiceAccount($decoded)->createMessaging();
            }

            $credentialsPath = config('firebase.credentials_path');

            if (! $credentialsPath || ! is_file($credentialsPath)) {
                Log::warning(
                    'FirebaseServiceProvider: credentials file not found at ' . $credentialsPath .
                    ' - push notifications will not be sent until this is configured.'
                );

                // Return null rather than throw, so app boot doesn't fail
                // just because Firebase isn't configured yet in this
                // environment. Consumers (PushNotificationService) check
                // for this and no-op gracefully.
                return null;
            }

            $factory = (new Factory)->withServiceAccount($credentialsPath);

            return $factory->createMessaging();
        });
    }

    /**
     * Parse FIREBASE_CREDENTIALS_JSON (raw or base64). Returns the
     * service-account array, or null if it is not usable. The value
     * itself is a secret: it is never logged or included in errors.
     */
    private function decodeCredentialsJson(string $value): ?array
    {
        $candidate = trim($value);
        if (! str_starts_with($candidate, '{')) {
            $base64Decoded = base64_decode($candidate, true);
            if ($base64Decoded === false) {
                return null;
            }
            $candidate = trim($base64Decoded);
        }

        $decoded = json_decode($candidate, true);
        if (! is_array($decoded)) {
            return null;
        }
        // Minimal service-account shape check (values not logged).
        if (($decoded['type'] ?? null) !== 'service_account'
            || empty($decoded['private_key'])
            || empty($decoded['client_email'])) {
            return null;
        }

        return $decoded;
    }
}
