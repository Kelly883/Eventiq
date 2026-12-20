<?php

namespace App\Features\PushNotifications\Controllers;

use App\Features\OfflineSync\Services\OfflineSyncEngine;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Requests\StoreDeviceTokenRequest;
use App\Features\PushNotifications\Services\PushNotificationService;
use App\Features\PushNotifications\Controllers\Concerns\RegistersDeviceToken;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;

class DeviceTokenController extends Controller
{
    use RegistersDeviceToken;

    public function __construct(private PushNotificationService $pushNotificationService)
    {
    }

    public function store(StoreDeviceTokenRequest $request)
    {
        return $this->registerDeviceToken($request);
    }

    public function destroy(Request $request, string $token)
    {
        $this->pushNotificationService->unregisterDevice($token, $request->user()->id);

        return response()->noContent();
    }

    public function updateOfflineStatus(Request $request, string $token): \Illuminate\Http\JsonResponse
    {
        $data = $request->validate([
            'offline_enabled' => ['required', 'boolean'],
        ]);
        // PRD step 159: token format sanity (non-empty, bounded).
        if (strlen($token) > 512) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'token' => ['The device token is invalid.'],
            ]);
        }

        // Hex tokens are case-insensitive (see OfflineSyncService).
        $device = PushNotificationDevice::whereIn('token_hash', [
                hash('sha256', $token),
                hash('sha256', strtolower($token)),
                hash('sha256', strtoupper($token)),
            ])
            ->where('user_id', $request->user()->id)
            ->first();

        if (!$device) {
            return response()->json(['message' => 'Device not found'], 404);
        }

        $device->update([
            'offline_enabled' => $data['offline_enabled'],
        ]);
        $device->markAsUsed();

        // Enabling offline sync (re)issues the device secret once.
        $secret = $data['offline_enabled'] ? $device->generateDeviceSecret() : null;

        $payload = (new \App\Features\PushNotifications\Http\Resources\PushNotificationDeviceResource($device->fresh()))
            ->toArray($request);
        if ($secret !== null) {
            $payload['deviceSecret'] = $secret;
        }

        return response()->json(array_merge(
            ['offline_enabled' => (bool) $device->offline_enabled],
            $payload
        ));
    }

    public function rotate(Request $request): \Illuminate\Http\JsonResponse
    {
        $currentToken = $request->header('X-Device-Token');

        if ($currentToken) {
            $currentToken = strtolower($currentToken);
            PushNotificationDevice::where('token_hash', hash('sha256', $currentToken))
                ->where('user_id', $request->user()->id)
                ->delete();

            // The rotated token no longer exists — its queued offline
            // operations are orphaned.
            (new OfflineSyncEngine())->purgeDeviceOperations([$currentToken]);
        }

        return response()->json([
            'message' => 'Device token rotated. Generate a new client-side token.',
        ]);
    }
}
