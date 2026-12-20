<?php

namespace App\Features\Localization\Http\Controllers;

use App\Http\Controllers\Controller;
use App\Models\LanguagePreference;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Validation\Rule;

class LanguagePreferenceController extends Controller
{
    public function show(Request $request): JsonResponse
    {
        $userId = $request->user()?->id;
        if (! $userId) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $pref = LanguagePreference::getOrCreateForUser($userId);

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

        $key = 'language-update:' . $userId;
        if (RateLimiter::tooManyAttempts($key, 5)) {
            return response()->json(['message' => 'Too many attempts. Please try again later.'], 429);
        }
        RateLimiter::hit($key, 60);

        // Normalise before validation so 'AR-EG', ' us ', 'usd' are
        // accepted in canonical form (same rules as the model).
        $normalised = [];
        if (is_string($request->input('language'))) {
            $normalised['language'] = LanguagePreference::normalizeLanguageCode($request->input('language'));
        }
        if (is_string($request->input('region'))) {
            $normalised['region'] = strtoupper(trim($request->input('region')));
        }
        if (is_string($request->input('currency'))) {
            $normalised['currency'] = strtoupper(trim($request->input('currency')));
        }
        if ($normalised !== []) {
            $request->merge($normalised);
        }

        $allowed = ['language','region','dateFormat','timeFormat','currency','numberFormat','rtlEnabled'];
        $unknown = array_diff(array_keys($request->all()), $allowed);
        if ($unknown !== [] || $request->all() === []) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'preferences' => ['Provide at least one known preference field'
                    . ($unknown !== [] ? '; unknown: ' . implode(', ', $unknown) : '') . '.'],
            ]);
        }

        // ValidationException renders as 422 with all errors for JSON requests.
        // rtlEnabled is accepted for backward compatibility but ignored:
        // it is always derived from the language by the model.
        $validated = $request->validate([
            'language' => ['sometimes', 'string', Rule::in(LanguagePreference::SUPPORTED_LANGUAGES)],
            'region' => ['sometimes', 'nullable', 'string', Rule::in(LanguagePreference::SUPPORTED_REGIONS)],
            'dateFormat' => ['sometimes', 'string', Rule::in(LanguagePreference::DATE_FORMATS)],
            'timeFormat' => ['sometimes', 'string', Rule::in(LanguagePreference::TIME_FORMATS)],
            'currency' => ['sometimes', 'nullable', 'string', Rule::in(LanguagePreference::SUPPORTED_CURRENCIES)],
            'numberFormat' => ['sometimes', 'string', Rule::in(LanguagePreference::NUMBER_FORMATS)],
            'rtlEnabled' => 'sometimes|boolean',
        ]);

        $pref = LanguagePreference::getOrCreateForUser($userId);

        $map = [
            'language' => 'language',
            'region' => 'region',
            'dateFormat' => 'date_format',
            'timeFormat' => 'time_format',
            'currency' => 'currency',
            'numberFormat' => 'number_format',
        ];

        $update = [];
        foreach ($map as $camel => $snake) {
            if (array_key_exists($camel, $validated)) {
                $update[$snake] = $validated[$camel];
            }
        }

        $old = $pref->only(array_keys($update));
        $pref->update($update);

        // PRD 296: audit records which fields changed, never the
        // preference values themselves (accessibility/language data
        // is sensitive user-behaviour data).
        $changed = [];
        foreach ($update as $field => $value) {
            if (($old[$field] ?? null) != $value) {
                $changed[] = $field;
            }
        }

        \App\Services\Audit\AuditLogger::log(
            'language_preferences_updated',
            $request->user(),
            'language_preference',
            $pref->id,
            'Updated language preferences',
            array_fill_keys($changed, null),
            array_fill_keys($changed, true),
            $request
        );

        return response()->json(
            array_merge($pref->fresh()->toArray(), ['message' => 'Language preferences updated']),
            200
        );
    }
}
