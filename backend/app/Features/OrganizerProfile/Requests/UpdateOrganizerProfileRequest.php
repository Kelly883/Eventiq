<?php

namespace App\Features\OrganizerProfile\Requests;

use Illuminate\Foundation\Http\FormRequest;

class UpdateOrganizerProfileRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    public function rules(): array
    {
        return [
            'displayName' => 'sometimes|required|string|max:255',
            'bio' => 'nullable|string|max:500',
            'avatarUrl' => 'nullable|string|max:2048',
            'email' => 'nullable|email|max:255',
            'phone' => 'nullable|string|max:50',
            'website' => 'nullable|url|max:2048',
            'socialLinks' => 'nullable|array',
            'socialLinks.twitter' => 'nullable|url|max:2048',
            'socialLinks.instagram' => 'nullable|url|max:2048',
            'socialLinks.linkedin' => 'nullable|url|max:2048',
            'socialLinks.youtube' => 'nullable|url|max:2048',
            'brandingColors' => 'nullable|array',
            'brandingColors.primaryColor' => ['nullable', 'string', 'regex:/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/'],
            'brandingColors.accentColor' => ['nullable', 'string', 'regex:/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/'],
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
            'notificationPreferences' => 'nullable|array',
            'notificationPreferences.ticketSales' => 'boolean',
            'notificationPreferences.eventReminders' => 'boolean',
            'notificationPreferences.platformUpdates' => 'boolean',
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
