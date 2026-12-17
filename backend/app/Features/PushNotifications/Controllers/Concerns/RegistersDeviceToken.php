<?php

namespace App\Features\PushNotifications\Controllers\Concerns;

use App\Features\PushNotifications\Exceptions\DeviceTokenConflictException;
use App\Features\PushNotifications\Http\Resources\PushNotificationDeviceResource;
use App\Features\PushNotifications\Requests\StoreDeviceTokenRequest;
use Illuminate\Http\JsonResponse;

/**
 * Shared device registration for both device-token controllers.
 *
 * The device secret is issued exactly once in the response: when the
 * device has none yet, or when the owner explicitly (re)enables
 * offline sync (offline_enabled=true), which rotates it. Only the
 * sha256 hash is stored. The raw token is never echoed back.
 */
trait RegistersDeviceToken
{
    protected function registerDeviceToken(StoreDeviceTokenRequest $request): JsonResponse
    {
        $validated = $request->validated();

        try {
            $device = $this->pushNotificationService->registerDevice(
                $request->user()->id,
                $validated['token'],
                $validated['provider'],
                $validated['device_type'],
                $validated['previous_token'] ?? null,
                (bool) ($validated['transfer'] ?? false),
            );
        } catch (DeviceTokenConflictException $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
                'reason' => 'device_token_conflict',
            ], 409);
        }

        $updates = [
            'device_name' => $validated['device_name'] ?? $device->device_name,
            'model' => $validated['model'] ?? $device->model,
            'app_version' => $validated['app_version'] ?? $device->app_version,
            'os_version' => $validated['os_version'] ?? $device->os_version,
            'locale' => $validated['locale'] ?? $device->locale,
            'timezone' => $validated['timezone'] ?? $device->timezone,
        ];

        if (array_key_exists('offline_enabled', $validated) && $validated['offline_enabled'] !== null) {
            $updates['offline_enabled'] = (bool) $validated['offline_enabled'];
        }

        $device->update($updates);

        $secret = null;
        if (empty($device->device_secret) || ($validated['offline_enabled'] ?? false) === true) {
            $secret = $device->generateDeviceSecret();
        }

        $data = (new PushNotificationDeviceResource($device->fresh()))->toArray($request);
        if ($secret !== null) {
            $data['deviceSecret'] = $secret;
        }

        return response()->json(['success' => true, 'data' => $data], 201);
    }
}
