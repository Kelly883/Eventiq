<?php

namespace App\Features\PushNotifications\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreDeviceTokenRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null;
    }

    /**
     * Compat shim: older FCM clients post {fcm_token, platform}.
     * Canonical contract is {token, provider, device_type}.
     */
    protected function prepareForValidation(): void
    {
        $merge = [];

        if (!$this->filled('token') && $this->filled('fcm_token')) {
            $merge['token'] = $this->input('fcm_token');
            $merge['provider'] = $this->input('provider', 'fcm');
        }

        if (!$this->filled('device_type') && $this->filled('platform')) {
            $merge['device_type'] = $this->input('platform');
        }

        if ($merge !== []) {
            $this->merge($merge);
        }
    }

    public function rules(): array
    {
        return [
            'token' => ['required', 'string', 'max:255'],
            // 'offline' = pseudonymous offline-sync device (64-hex token),
            // not a push provider.
            'provider' => ['required', 'string', 'in:fcm,apns,offline'],
            'device_type' => ['required', 'string', 'in:web,ios,android'],
            'previous_token' => ['nullable', 'string', 'max:255'],
            'user_id' => ['prohibited'], // owner is always the authenticated user (PRD 290)
            'offline_enabled' => ['nullable', 'boolean'],
            // Accepted for client compatibility, IGNORED: a live
            // token owned by another user always conflicts; the
            // owner must unregister first (audit 2026-12-30 #14).
            'transfer' => ['nullable', 'boolean'],
            'device_name' => ['nullable', 'string', 'max:255'],
            'model' => ['nullable', 'string', 'max:255'],
            'app_version' => ['nullable', 'string', 'max:50'],
            'os_version' => ['nullable', 'string', 'max:50'],
            'locale' => ['nullable', 'string', 'max:10'],
            'timezone' => ['nullable', 'string', 'max:100'],
        ];
    }
}
