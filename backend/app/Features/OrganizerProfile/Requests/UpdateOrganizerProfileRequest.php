<?php

namespace App\Features\OrganizerProfile\Requests;

use App\Models\Organizer;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Http\Exceptions\HttpResponseException;

class UpdateOrganizerProfileRequest extends FormRequest
{
    public function authorize(): bool
    {
        // Authorization precedes validation: a non-organizer gets
        // 403 and an organizer without a profile gets 404, never a
        // 422 that leaks the validation contract first.
        $user = $this->user();
        if (! $user) {
            throw new HttpResponseException(response()->json(['message' => 'Unauthenticated'], 401));
        }
        $hasProfile = Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->exists();
        $isOrganizer = $hasProfile || $user->hasRole('organizer') || $user->hasRole('Organizer')
            || $user->roles()->whereIn('name', ['organizer', 'Organizer'])->exists();
        if (! $isOrganizer) {
            throw new HttpResponseException(response()->json(['message' => 'Forbidden — organizer role required'], 403));
        }
        if (! $hasProfile) {
            throw new HttpResponseException(response()->json(['message' => 'Organizer profile not found'], 404));
        }

        return true;
    }

    public function rules(): array
    {
        return [
            'displayName' => 'sometimes|required|string|max:255',
            'bio' => 'nullable|string|max:500',
            // http(s) or our own /storage path only — never
            // javascript:/data: URLs rendered into <img src>/href.
            'avatarUrl' => ['nullable', 'string', 'max:2048', function ($attribute, $value, $fail) {
                if ($value !== null && ! preg_match('#^(https?://|/storage/)#i', $value)) {
                    $fail('The avatar url must be a valid URL.');
                }
            }],
            'email' => 'nullable|email|max:255',
            'phone' => 'nullable|string|max:50',
            'website' => 'nullable|url|max:2048',
            'socialLinks' => 'nullable|array|max:10',
            'socialLinks.twitter' => 'nullable|url|max:2048',
            'socialLinks.instagram' => 'nullable|url|max:2048',
            'socialLinks.linkedin' => 'nullable|url|max:2048',
            'socialLinks.youtube' => 'nullable|url|max:2048',
            // PRD 279: arbitrary keys are stored and publicly returned,
            // so every value must be a safe URL / hex color / boolean —
            // not just the named ones.
            'socialLinks.*' => 'nullable|url|max:2048',
            'brandingColors' => 'nullable|array|max:10',
            'brandingColors.primaryColor' => ['nullable', 'string', 'regex:/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/'],
            'brandingColors.accentColor' => ['nullable', 'string', 'regex:/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/'],
            'brandingColors.*' => ['nullable', 'string', 'regex:/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/'],
            'timezone' => 'nullable|string|max:100',
            'currency' => 'nullable|string|size:3',
            'country' => 'nullable|string|max:2',
            // verificationStatus, commissionRate and paymentDefault are
            // deliberately absent: they are platform-controlled, and letting
            // an organizer set their own verified status or commission rate
            // through the self-service profile endpoint is a privilege hole.
            'isPublic' => 'sometimes|boolean',
            'emailPublic' => 'sometimes|boolean',
            'phonePublic' => 'sometimes|boolean',
            'hideSocialLinks' => 'sometimes|boolean',
            'hideBrandingColors' => 'sometimes|boolean',
            'notificationPreferences' => 'nullable|array|max:10',
            'notificationPreferences.ticketSales' => 'boolean',
            'notificationPreferences.eventReminders' => 'boolean',
            'notificationPreferences.platformUpdates' => 'boolean',
            'notificationPreferences.*' => 'boolean',
        ];
    }

    public function messages(): array
    {
        return [
            'brandingColors.primaryColor.regex' => 'The primary color must be a valid hex color (e.g. #FF5733).',
            'brandingColors.accentColor.regex' => 'The accent color must be a valid hex color (e.g. #FF5733).',
            'socialLinks.*.url' => 'Each social link must be a valid URL.',
            'currency.size' => 'The currency must be a 3-letter ISO code (e.g. NGN, USD).',
            'country.size' => 'The country must be a 2-letter ISO code (e.g. NG, US).',
        ];
    }
}
