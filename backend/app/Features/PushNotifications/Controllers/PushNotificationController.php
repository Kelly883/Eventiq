<?php

namespace App\Features\PushNotifications\Controllers;

use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

class PushNotificationController extends Controller
{
    public function __construct(private \App\Features\PushNotifications\Services\PushNotificationService $pushNotificationService)
    {
    }

    public function preferences()
    {
        // Restores a soft-deleted row instead of colliding with the
        // unique user_id index (see DeliveryPreferences::firstOrCreateForUser).
        $preferences = DeliveryPreferences::firstOrCreateForUser(request()->user()->id);

        // ->json(new JsonResource(...)) serializes WITHOUT the `data`
        // wrapper; the SPA api client reads response.data.data.* and the
        // endpoint contract tests assert the wrapped shape, so force the
        // standard resource envelope explicitly.
        return response()->json(
            \App\Features\PushNotifications\Http\Resources\DeliveryPreferencesResource::make($preferences)
                ->response()->getData(true)
        );
    }

    public function updatePreferences(Request $request)
    {
        $preferences = DeliveryPreferences::firstOrCreateForUser($request->user()->id);

        $unknown = array_diff(array_keys($request->all()), [
            'push_notifications_enabled', 'push_order_confirmation', 'push_event_reminder',
            'push_checkin_alert', 'push_promotional_offers',
        ]);
        if ($unknown !== []) {
            throw \Illuminate\Validation\ValidationException::withMessages(
                collect($unknown)->mapWithKeys(fn ($k) => [$k => 'Unknown preference field.'])->all());
        }
        $validated = $request->validate([
            'push_notifications_enabled' => ['boolean'],
            'push_order_confirmation' => ['boolean'],
            'push_event_reminder' => ['boolean'],
            'push_checkin_alert' => ['boolean'],
            'push_promotional_offers' => ['boolean'],
        ]);

        // Master-switch trap fix: enabling a category re-enables
        // the master switch unless the caller explicitly set the
        // master in the same request.
        if (! array_key_exists('push_notifications_enabled', $validated)) {
            foreach (['push_order_confirmation', 'push_event_reminder', 'push_checkin_alert', 'push_promotional_offers'] as $column) {
                if (! empty($validated[$column])) {
                    $validated['push_notifications_enabled'] = true;
                }
            }
        }

        $preferences->update($validated);

        // Same envelope as preferences() - see comment there.
        return response()->json(
            \App\Features\PushNotifications\Http\Resources\DeliveryPreferencesResource::make($preferences)
                ->response()->getData(true)
        );
    }

    public function templates()
    {
        $templates = PushNotificationTemplate::active()->get();

        return response()->json(
            \App\Features\PushNotifications\Http\Resources\PushNotificationTemplateResource::collection($templates)
        );
    }

    public function test(Request $request)
    {
        $validated = $request->validate([
            'template_id' => ['required', 'string', 'exists:push_notification_templates,id'],
            'variables' => ['required', 'array', 'max:50'],
            'variables.*' => ['nullable', function ($attr, $value, $fail) {
                if (!is_scalar($value) || strlen((string) $value) > 500) { $fail('Variable values must be scalars up to 500 characters.'); }
            }],
        ]);

        $template = PushNotificationTemplate::findOrFail($validated['template_id']);

        if (!$template->is_active) {
            return response()->json(['message' => 'Template is not active'], 422);
        }

        $rendered = $template->render($validated['variables']);
        $parts = $template->renderParts($validated['variables']);

        try {
            // Send the RENDERED title/body (previously the raw template
            // with literal {{placeholders}} was sent). This is an
            // explicit test to the user's own devices, so it bypasses
            // preference/quiet-hours/cap enforcement.
            $result = $this->pushNotificationService->sendToUser(
                $request->user()->id,
                $parts['title'],
                $parts['body'],
                $validated['variables'],
                type: $template->type,
                bypassPreferences: true,
            );

            return response()->json([
                'message' => 'Test notification sent successfully',
                'rendered' => $rendered,
                'result' => $result,
            ]);
        } catch (\Throwable $e) {
            Log::error('Push notification test failed: ' . $e->getMessage());

            return response()->json([
                'message' => 'Failed to send test notification',
                'rendered' => $rendered,
            ], 422);
        }
    }
}
