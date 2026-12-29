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
            // Own storage only: an avatar URL is rendered into
            // <img src> on public pages, so an arbitrary external
            // URL is a tracking/hotlink (and content-swap) vector.
            // Only this organizer's own uploaded avatar object —
            // bare path, /storage path, or https URL on a
            // configured own-storage host — may be set; new
            // avatars normally arrive via upload-avatar.
            'avatarUrl' => ['nullable', 'string', 'max:2048', function ($attribute, $value, $fail) {
                if ($value !== null && ! $this->isOwnStorageAvatarUrl((string) $value)) {
                    $fail('The avatar url must be an uploaded avatar on this platform.');
                }
            }],
            'email' => 'nullable|email|max:255',
            'phone' => 'nullable|string|max:50',
            // Public links must be https (no http downgrade, no
            // javascript:/data:, no embedded credentials).
            'website' => $this->httpsUrlRules(),
            'socialLinks' => 'nullable|array|max:10',
            'socialLinks.twitter' => $this->httpsUrlRules(),
            'socialLinks.instagram' => $this->httpsUrlRules(),
            'socialLinks.linkedin' => $this->httpsUrlRules(),
            'socialLinks.youtube' => $this->httpsUrlRules(),
            // PRD 279: arbitrary keys are stored and publicly returned,
            // so every value must be a safe URL / hex color / boolean —
            // not just the named ones.
            'socialLinks.*' => $this->httpsUrlRules(),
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

    /** @return array<int,mixed> */
    private function httpsUrlRules(): array
    {
        return ['nullable', 'url', 'max:2048', function ($attribute, $value, $fail) {
            if ($value === null || $value === '') {
                return;
            }
            $parts = parse_url((string) $value);
            if (! is_array($parts)
                || strtolower($parts['scheme'] ?? '') !== 'https'
                || empty($parts['host'])
                || isset($parts['user']) || isset($parts['pass'])) {
                $fail('The :attribute must be a valid https URL.');
            }
        }];
    }

    private function isOwnStorageAvatarUrl(string $value): bool
    {
        $userId = (string) ($this->user()?->id ?? '');
        if ($userId === '' || str_contains($value, '..') || preg_match('/[\x00-\x20]/', $value)) {
            return false;
        }
        $file = '[A-Za-z0-9][A-Za-z0-9._-]*\.(?:jpg|jpeg|png|webp)';
        $ownPath = '#^(?:storage/)?avatars/'.preg_quote($userId, '#').'/'.$file.'$#i';
        if (preg_match($ownPath, ltrim($value, '/'))) {
            return ! str_contains($value, '://');
        }
        $parts = parse_url($value);
        if (! is_array($parts) || empty($parts['host']) || isset($parts['user']) || isset($parts['pass'])) {
            return false;
        }
        $path = ltrim(urldecode($parts['path'] ?? ''), '/');
        $bucket = (string) config('filesystems.disks.s3.bucket');
        if ($bucket !== '' && str_starts_with($path, $bucket.'/')) {
            $path = substr($path, strlen($bucket) + 1); // path-style S3
        }
        if (! preg_match($ownPath, $path)) {
            return false;
        }
        $scheme = strtolower($parts['scheme'] ?? '');
        $host = strtolower($parts['host']);
        $appHost = strtolower((string) parse_url((string) config('app.url'), PHP_URL_HOST));
        $appScheme = strtolower((string) parse_url((string) config('app.url'), PHP_URL_SCHEME));
        // http only for the app's own host when the app itself is
        // configured http (local dev public-disk URLs).
        if ($scheme === 'http') {
            return $appScheme === 'http' && $host === $appHost;
        }
        if ($scheme !== 'https') {
            return false;
        }
        $ownHosts = array_filter(array_map(
            fn ($url) => strtolower((string) parse_url((string) $url, PHP_URL_HOST)),
            [
                config('app.url'),
                config('filesystems.disks.s3.url'),
                config('filesystems.disks.s3.endpoint'),
                env('AWS_URL', ''),
            ]
        ));
        if ($bucket !== '') {
            $region = (string) config('filesystems.disks.s3.region');
            $ownHosts[] = strtolower($bucket).'.s3.amazonaws.com';
            $ownHosts[] = 's3.amazonaws.com';
            if ($region !== '') {
                $ownHosts[] = strtolower($bucket).'.s3.'.$region.'.amazonaws.com';
                $ownHosts[] = 's3.'.$region.'.amazonaws.com';
            }
        }

        return in_array($host, array_unique($ownHosts), true);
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
