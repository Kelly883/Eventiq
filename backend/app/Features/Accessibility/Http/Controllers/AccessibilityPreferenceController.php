<?php

namespace App\Features\Accessibility\Http\Controllers;

use App\Http\Controllers\Controller;
use App\Models\AccessibilityPreference;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class AccessibilityPreferenceController extends Controller
{
    public function show(Request $request): JsonResponse
    {
        $userId = $request->user()?->id;
        if (! $userId) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $pref = AccessibilityPreference::getOrCreateForUser($userId);

        return response()->json(
            array_merge($pref->toArray(), ['message' => 'Preferences loaded']),
            200
        );
    }

    public function update(Request $request): JsonResponse
    {
        $userId = $request->user()?->id;
        if (! $userId) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        if (is_string($request->input('colorBlindnessMode'))) {
            $request->merge([
                'colorBlindnessMode' => strtolower(trim($request->input('colorBlindnessMode'))),
            ]);
        }

        // ValidationException renders as 422 with all errors for JSON requests.
        $validated = $request->validate([
            'fontSize' => ['sometimes', function (string $attribute, $value, \Closure $fail) {
                if (is_bool($value)) {
                    $fail('The font size field must be an integer.');
                }
            }, 'integer', 'min:12', 'max:24'],
            'highContrast' => 'sometimes|boolean',
            'screenReaderOptimized' => 'sometimes|boolean',
            'focusIndicatorEnhanced' => 'sometimes|boolean',
            'motionReduced' => 'sometimes|boolean',
            'lineHeight' => 'sometimes|numeric|between:1.0,2.0',
            'letterSpacing' => 'sometimes|numeric|min:0|max:0.2',
            'wordSpacing' => 'sometimes|numeric|min:0|max:0.2',
            'colorBlindnessMode' => ['sometimes', 'string', Rule::in(AccessibilityPreference::COLOR_BLINDNESS_MODES)],
        ]);

        $pref = AccessibilityPreference::getOrCreateForUser($userId);

        $map = [
            'fontSize' => 'font_size',
            'highContrast' => 'high_contrast',
            'screenReaderOptimized' => 'screen_reader_optimized',
            'focusIndicatorEnhanced' => 'focus_indicator_enhanced',
            'motionReduced' => 'motion_reduced',
            'lineHeight' => 'line_height',
            'letterSpacing' => 'letter_spacing',
            'wordSpacing' => 'word_spacing',
            'colorBlindnessMode' => 'color_blindness_mode',
        ];

        $update = [];
        foreach ($map as $camel => $snake) {
            if (array_key_exists($camel, $validated)) {
                $update[$snake] = $validated[$camel];
            }
        }

        $pref->update($update);

        \App\Services\Audit\AuditLogger::log(
            'update',
            $request->user(),
            'accessibility_preference',
            $pref->id,
            'Updated accessibility preferences',
            [],
            $update,
            $request
        );

        return response()->json(
            array_merge($pref->fresh()->toArray(), ['message' => 'Accessibility preferences updated']),
            200
        );
    }
}
