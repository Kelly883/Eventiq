<?php

namespace App\Features\PushNotifications\Controllers;

use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Requests\DeleteDeviceTokenRequest;
use App\Features\PushNotifications\Requests\StoreDeviceTokenRequest;
use App\Features\PushNotifications\Services\PushNotificationService;
use App\Features\PushNotifications\Controllers\Concerns\RegistersDeviceToken;
use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class DeviceTokenManagementController extends Controller
{
    use RegistersDeviceToken;

    public function __construct(private PushNotificationService $pushNotificationService)
    {
    }

    public function register(StoreDeviceTokenRequest $request): JsonResponse
    {
        return $this->registerDeviceToken($request);
    }

    public function destroy(DeleteDeviceTokenRequest $request)
    {
        $validated = $request->validated();

        $device = PushNotificationDevice::where('token_hash', hash('sha256', $validated['token']))
            ->where('user_id', $request->user()->id)
            ->first();

        if (! $device) {
            return response()->json(['success' => false, 'message' => 'Device not found'], 404);
        }

        $device->delete();

        return response()->noContent();
    }
}
