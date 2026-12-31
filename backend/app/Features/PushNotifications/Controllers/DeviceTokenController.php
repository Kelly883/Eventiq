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

    /**
     * GET /api/notifications/device-tokens (PRD 214)
     * The caller's registered devices. Token material is never
     * serialized — only identity/sync metadata for the device page.
     */
    public function index(Request $request): \Illuminate\Http\JsonResponse
    {
        $devices = PushNotificationDevice::query()
            ->where('user_id', $request->user()->id)
            ->orderByDesc('last_used_at')
            ->orderByDesc('created_at')
            ->get()
            ->map(fn (PushNotificationDevice $d) => $this->presentDevice($d))
            ->all();

        return response()->json(['data' => $devices]);
    }

    /**
     * PATCH /api/notifications/device-tokens/{id} (PRD 214)
     * Edit own device metadata: display name, locale, timezone,
     * offline flag. Used by per-device Edit and Apply-to-All.
     */
    public function updateDevice(Request $request, string $id): \Illuminate\Http\JsonResponse
    {
        $validated = $request->validate([
            'device_name' => ['sometimes', 'nullable', 'string', 'max:100'],
            'locale' => ['sometimes', 'nullable', 'string', 'max:16'],
            'timezone' => ['sometimes', 'nullable', 'string', 'max:64'],
            'offline_enabled' => ['sometimes', 'boolean'],
        ]);
        $device = PushNotificationDevice::query()
            ->where('user_id', $request->user()->id)
            ->findOrFail($id);
        // Validated allowlist only; every column is
        // migration-guaranteed, so no Schema probe in the submit path.
        $updates = $validated;
        if ($updates !== []) {
            $device->forceFill($updates)->save();
        }

        return response()->json(['data' => $this->presentDevice($device->fresh())]);
    }

    /** DELETE /api/notifications/device-tokens/{id} — remove own device. */
    public function destroyDevice(Request $request, string $id): \Illuminate\Http\JsonResponse
    {
        $device = PushNotificationDevice::query()
            ->where('user_id', $request->user()->id)
            ->findOrFail($id);
        $device->delete();

        return response()->json(['message' => 'Device removed.', 'id' => $id]);
    }

    private function presentDevice(PushNotificationDevice $device): array
    {
        return [
            'id' => $device->id,
            'device_name' => $device->device_name,
            'device_type' => $device->device_type,
            'provider' => $device->provider,
            'model' => $device->model ?? null,
            'app_version' => $device->app_version ?? null,
            'os_version' => $device->os_version ?? null,
            'locale' => $device->locale ?? null,
            'timezone' => $device->timezone ?? null,
            'offline_enabled' => (bool) $device->offline_enabled,
            'last_sync_at' => $device->last_sync_at?->toIso8601String(),
            'last_used_at' => $device->last_used_at?->toIso8601String(),
            'error_count' => (int) ($device->error_count ?? 0),
            'created_at' => $device->created_at?->toIso8601String(),
        ];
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
            $deleted = PushNotificationDevice::where('token_hash', hash('sha256', $currentToken))
                ->where('user_id', $request->user()->id)
                ->delete();

            // Purge ONLY when the caller actually owned the device
            // (audit 2026-12-30 #12): naming a victim's token must
            // not destroy their queued offline operations.
            if ($deleted > 0) {
                (new OfflineSyncEngine())->purgeDeviceOperations([$currentToken]);
            }
        }

        return response()->json([
            'message' => 'Device token rotated. Generate a new client-side token.',
        ]);
    }
}
