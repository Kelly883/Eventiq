<?php

namespace App\Features\Delivery\Controllers;

use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Http\Controllers\Controller;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * PRD 203 DeliverySettingsPage backend.
 *
 * The delivery_preferences table already carries the four-card
 * settings (methods, timing, notifications, backup) from the
 * 2026_07_22 full-schema migration, but no endpoint exposed them.
 * Reads/writes are column-guarded so a partially migrated database
 * degrades to defaults instead of 500ing. Email/phone are stored
 * encrypted (the singular DeliveryPreference model casts them
 * `encrypted`); reads fall back to plaintext for legacy rows.
 *
 * Wiring: email_enabled / receive_reminders / promotional_offers
 * also update the email_* columns the delivery + inbox services
 * actually gate on, so the toggles change real behaviour.
 * delivery_timing and backup_method are honoured at purchase time
 * by TicketResendService::dispatchPurchaseEmail().
 */
class DeliverySettingsController extends Controller
{
    private const METHODS = ['email', 'sms', 'dashboard'];
    private const TIMINGS = ['immediate', 'scheduled_1h_before', 'scheduled_24h_before'];
    private const LANGUAGES = ['en', 'es', 'fr', 'de', 'pt', 'zh', 'ja', 'ar', 'he'];

    /** Settings field => delivery_preferences column (same name). */
    private const FIELDS = [
        'email_enabled', 'sms_enabled', 'dashboard_enabled',
        'primary_method', 'backup_method', 'delivery_timing',
        'receive_confirmation', 'receive_reminders',
        'event_cancellations', 'refund_confirmations', 'promotional_offers',
        'language_preference',
    ];

    private const DEFAULTS = [
        'email_enabled' => true,
        'sms_enabled' => false,
        'dashboard_enabled' => true,
        'primary_method' => 'email',
        'backup_method' => null,
        'delivery_timing' => 'immediate',
        'receive_confirmation' => true,
        'receive_reminders' => true,
        'event_cancellations' => true,
        'refund_confirmations' => true,
        'promotional_offers' => false,
        'language_preference' => 'en',
    ];

    public function show(Request $request): JsonResponse
    {
        return response()->json(['data' => $this->payload($request->user())]);
    }

    public function update(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'email_enabled' => ['sometimes', 'boolean'],
            'sms_enabled' => ['sometimes', 'boolean'],
            'dashboard_enabled' => ['sometimes', 'boolean'],
            'email_address' => ['sometimes', 'nullable', 'email', 'max:255'],
            'phone_number' => ['sometimes', 'nullable', 'string', 'max:32', 'regex:/^\+[1-9]\d{7,14}$/'],
            'primary_method' => ['sometimes', Rule::in(self::METHODS)],
            'backup_method' => ['sometimes', 'nullable', Rule::in(self::METHODS)],
            'delivery_timing' => ['sometimes', Rule::in(self::TIMINGS)],
            'receive_confirmation' => ['sometimes', 'boolean'],
            'receive_reminders' => ['sometimes', 'boolean'],
            'event_cancellations' => ['sometimes', 'boolean'],
            'refund_confirmations' => ['sometimes', 'boolean'],
            'promotional_offers' => ['sometimes', 'boolean'],
            'language_preference' => ['sometimes', Rule::in(self::LANGUAGES)],
        ]);

        $user = $request->user();
        $current = $this->payload($user);
        $primary = $validated['primary_method'] ?? $current['primary_method'];
        $backup = array_key_exists('backup_method', $validated)
            ? $validated['backup_method'] : $current['backup_method'];
        if ($backup !== null && $backup === $primary) {
            throw ValidationException::withMessages([
                'backup_method' => ['Backup method must differ from the primary method.'],
            ]);
        }
        // At least one channel must stay on, or tickets have nowhere
        // to be delivered.
        $anyEnabled = collect(['email_enabled', 'sms_enabled', 'dashboard_enabled'])
            ->contains(fn ($f) => (bool) ($validated[$f] ?? $current[$f]));
        if (! $anyEnabled) {
            throw ValidationException::withMessages([
                'email_enabled' => ['Keep at least one delivery method enabled.'],
            ]);
        }

        $prefs = DeliveryPreferences::firstOrCreateForUser($user->id);
        $updates = [];
        foreach (self::FIELDS as $field) {
            if (array_key_exists($field, $validated) && Schema::hasColumn('delivery_preferences', $field)) {
                $updates[$field] = $validated[$field];
            }
        }
        // Mirror into the columns delivery/inbox gating reads.
        $mirrors = [
            'email_enabled' => 'email_ticket_updates',
            'receive_reminders' => 'email_event_reminders',
            'promotional_offers' => 'email_marketing',
        ];
        foreach ($mirrors as $field => $column) {
            if (array_key_exists($field, $validated) && Schema::hasColumn('delivery_preferences', $column)) {
                $updates[$column] = (bool) $validated[$field];
            }
        }
        if (array_key_exists('email_address', $validated) && Schema::hasColumn('delivery_preferences', 'email_address')) {
            $updates['email_address'] = $validated['email_address']
                ? Crypt::encryptString($validated['email_address']) : null;
            if (Schema::hasColumn('delivery_preferences', 'email_verified')) {
                // Verified when it is the verified account email, or
                // when re-saving the same address a code already
                // verified (PRD 259). A different address starts
                // unverified and any outstanding code for the old
                // address is invalidated.
                $sameAsCurrent = $validated['email_address'] !== null
                    && strtolower($validated['email_address']) === strtolower((string) $current['email_address']);
                $updates['email_verified'] = $validated['email_address'] !== null
                    && ((strtolower($validated['email_address']) === strtolower((string) $user->email)
                        && $user->email_verified_at !== null)
                        || ($sameAsCurrent && ! empty($current['email_verified'])));
                if (! $sameAsCurrent) {
                    $this->invalidateCodes($user, 'email');
                }
            }
        }
        if (array_key_exists('phone_number', $validated) && Schema::hasColumn('delivery_preferences', 'phone_number')) {
            $updates['phone_number'] = $validated['phone_number']
                ? Crypt::encryptString($validated['phone_number']) : null;
            if (Schema::hasColumn('delivery_preferences', 'phone_verified')) {
                $sameAsCurrent = $validated['phone_number'] !== null
                    && $validated['phone_number'] === $current['phone_number'];
                $updates['phone_verified'] = $sameAsCurrent && ! empty($current['phone_verified']);
                if (! $sameAsCurrent) {
                    $this->invalidateCodes($user, 'phone');
                }
            }
        }
        if ($updates !== []) {
            DB::table('delivery_preferences')->where('id', $prefs->id)->update(
                $updates + ['updated_at' => now()]
            );
        }

        return response()->json(['data' => $this->payload($user)]);
    }


    /**
     * PRD 259: send a 6-digit code to the delivery email address.
     * Accepts an optional email_address (persisted unverified first,
     * so the code binds to the stored target). Already-verified
     * addresses short-circuit without sending.
     */
    public function requestEmailVerification(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'email_address' => ['sometimes', 'nullable', 'email', 'max:255'],
        ]);
        $user = $request->user();
        if (array_key_exists('email_address', $validated)) {
            $patch = new Request(['email_address' => $validated['email_address']]);
            $patch->setUserResolver(fn () => $user);
            $this->update($patch);
        }
        $payload = $this->payload($user);
        $target = $payload['email_address'];
        if (! $target) {
            throw ValidationException::withMessages([
                'email_address' => ['Add a delivery email address first.'],
            ]);
        }
        if ($payload['email_verified']) {
            return response()->json(['data' => $payload + ['already_verified' => true]]);
        }

        $code = $this->issueCode($user, 'email', strtolower($target));
        Notification::route('mail', $target)
            ->notify(new \App\Notifications\DeliveryContactVerificationCode($code, self::CODE_TTL_MINUTES));

        return response()->json([
            'message' => 'Verification code sent to your delivery email address.',
            'data' => ['expires_in_minutes' => self::CODE_TTL_MINUTES],
        ]);
    }

    public function confirmEmailVerification(Request $request): JsonResponse
    {
        $validated = $request->validate(['code' => ['required', 'string', 'size:6']]);
        $user = $request->user();
        $payload = $this->payload($user);
        $this->consumeCode($user, 'email', strtolower((string) $payload['email_address']), $validated['code']);
        $this->markVerified($user, 'email_verified');

        return response()->json([
            'message' => 'Delivery email verified.',
            'data' => $this->payload($user),
        ]);
    }

    /**
     * PRD 259: SMS code to the delivery phone, only when the Termii
     * provider is configured. Unconfigured is an honest 501, never a
     * fake code or a silent verified flag.
     */
    public function requestPhoneVerification(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'phone_number' => ['sometimes', 'nullable', 'string', 'max:32', 'regex:/^\+[1-9]\d{7,14}$/'],
        ]);
        if (! $this->smsConfigured()) {
            return response()->json([
                'error' => 'sms_not_configured',
                'message' => 'SMS verification is not available yet because no SMS provider is configured.',
            ], 501);
        }
        $user = $request->user();
        if (array_key_exists('phone_number', $validated)) {
            $patch = new Request(['phone_number' => $validated['phone_number']]);
            $patch->setUserResolver(fn () => $user);
            $this->update($patch);
        }
        $payload = $this->payload($user);
        $target = $payload['phone_number'];
        if (! $target) {
            throw ValidationException::withMessages([
                'phone_number' => ['Add a phone number first.'],
            ]);
        }
        if ($payload['phone_verified']) {
            return response()->json(['data' => $payload + ['already_verified' => true]]);
        }

        $code = $this->issueCode($user, 'phone', $target);
        $result = app(\App\Services\TicketDeliveryService::class)->sendViaSms(
            $target,
            "Your Eventiq verification code is {$code}. It expires in ".self::CODE_TTL_MINUTES.' minutes.',
        );
        if (! ($result['sent'] ?? false)) {
            $this->invalidateCodes($user, 'phone');

            return response()->json([
                'error' => 'sms_send_failed',
                'message' => 'We could not send the SMS code. Please try again later.',
            ], 502);
        }

        return response()->json([
            'message' => 'Verification code sent by SMS.',
            'data' => ['expires_in_minutes' => self::CODE_TTL_MINUTES],
        ]);
    }

    public function confirmPhoneVerification(Request $request): JsonResponse
    {
        $validated = $request->validate(['code' => ['required', 'string', 'size:6']]);
        $user = $request->user();
        $payload = $this->payload($user);
        $this->consumeCode($user, 'phone', (string) $payload['phone_number'], $validated['code']);
        $this->markVerified($user, 'phone_verified');

        return response()->json([
            'message' => 'Phone number verified.',
            'data' => $this->payload($user),
        ]);
    }

    private const CODE_TTL_MINUTES = 15;
    private const CODE_MAX_ATTEMPTS = 5;
    private const CODE_RESEND_COOLDOWN_SECONDS = 60;

    private function smsConfigured(): bool
    {
        return ! empty(config('ticket-delivery.sms.api_key'))
            && ! empty(config('ticket-delivery.sms.sender_id'));
    }

    private function codeHash(string $channel, string $target, string $code): string
    {
        return hash_hmac('sha256', "{$channel}|{$target}|{$code}", (string) config('app.key'));
    }

    /** Issue a fresh code, replacing any outstanding one. */
    private function issueCode(User $user, string $channel, string $target): string
    {
        if (! Schema::hasTable('delivery_contact_verifications')) {
            abort(503, 'Verification is temporarily unavailable.');
        }
        $latest = DB::table('delivery_contact_verifications')
            ->where('user_id', $user->id)->where('channel', $channel)
            ->orderByDesc('id')->first();
        if ($latest && $latest->consumed_at === null
            && now()->diffInSeconds($latest->created_at, true) < self::CODE_RESEND_COOLDOWN_SECONDS) {
            throw ValidationException::withMessages([
                'code' => ['Please wait a minute before requesting another code.'],
            ]);
        }
        $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        DB::table('delivery_contact_verifications')
            ->where('user_id', $user->id)->where('channel', $channel)
            ->whereNull('consumed_at')->delete();
        DB::table('delivery_contact_verifications')->insert([
            'user_id' => $user->id,
            'channel' => $channel,
            'target_hash' => hash('sha256', $target),
            'code_hash' => $this->codeHash($channel, $target, $code),
            'attempts' => 0,
            'expires_at' => now()->addMinutes(self::CODE_TTL_MINUTES),
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        return $code;
    }

    /** Verify + consume a code, or throw a 422. Never marks verified. */
    private function consumeCode(User $user, string $channel, string $target, string $code): void
    {
        if (! Schema::hasTable('delivery_contact_verifications') || $target === '') {
            throw ValidationException::withMessages(['code' => ['That code is invalid or has expired.']]);
        }
        $row = DB::table('delivery_contact_verifications')
            ->where('user_id', $user->id)->where('channel', $channel)
            ->whereNull('consumed_at')->orderByDesc('id')->first();
        $invalid = ! $row
            || ! hash_equals((string) $row->target_hash, hash('sha256', $target))
            || now()->greaterThan($row->expires_at)
            || (int) $row->attempts >= self::CODE_MAX_ATTEMPTS;
        if ($invalid) {
            throw ValidationException::withMessages(['code' => ['That code is invalid or has expired. Request a new one.']]);
        }
        // Atomically claim one attempt before comparing, so parallel
        // guesses cannot exceed the cap (check-then-increment race).
        $claimed = DB::table('delivery_contact_verifications')
            ->where('id', $row->id)->whereNull('consumed_at')
            ->where('attempts', '<', self::CODE_MAX_ATTEMPTS)
            ->increment('attempts');
        if ($claimed === 0) {
            throw ValidationException::withMessages(['code' => ['That code is invalid or has expired. Request a new one.']]);
        }
        if (! hash_equals((string) $row->code_hash, $this->codeHash($channel, $target, $code))) {
            throw ValidationException::withMessages(['code' => ['That code is incorrect.']]);
        }
        DB::table('delivery_contact_verifications')->where('id', $row->id)
            ->update(['consumed_at' => now(), 'updated_at' => now()]);
    }

    private function invalidateCodes(User $user, string $channel): void
    {
        if (Schema::hasTable('delivery_contact_verifications')) {
            DB::table('delivery_contact_verifications')
                ->where('user_id', $user->id)->where('channel', $channel)
                ->whereNull('consumed_at')->delete();
        }
    }

    private function markVerified(User $user, string $column): void
    {
        $prefs = DeliveryPreferences::firstOrCreateForUser($user->id);
        if (Schema::hasColumn('delivery_preferences', $column)) {
            DB::table('delivery_preferences')->where('id', $prefs->id)
                ->update([$column => true, 'updated_at' => now()]);
        }
    }

    private function payload(User $user): array
    {
        $prefs = DeliveryPreferences::firstOrCreateForUser($user->id);
        $row = DB::table('delivery_preferences')->where('id', $prefs->id)->first();

        $out = [];
        foreach (self::FIELDS as $field) {
            $value = $row->{$field} ?? null;
            $out[$field] = $value === null
                ? self::DEFAULTS[$field]
                : (is_bool(self::DEFAULTS[$field]) ? (bool) $value : $value);
        }
        // email_enabled reflects the gate the delivery service reads.
        if (Schema::hasColumn('delivery_preferences', 'email_ticket_updates')
            && ($row->email_ticket_updates ?? null) !== null
            && ! Schema::hasColumn('delivery_preferences', 'email_enabled')) {
            $out['email_enabled'] = (bool) $row->email_ticket_updates;
        }

        $email = $this->decrypt($row->email_address ?? null) ?? $user->email;
        $phone = $this->decrypt($row->phone_number ?? null) ?? ($user->phone ?? null);
        $out['email_address'] = $email;
        $out['phone_number'] = $phone;
        $out['email_verified'] = (bool) ($row->email_verified ?? false)
            || ($email === $user->email && $user->email_verified_at !== null);
        $out['phone_verified'] = (bool) ($row->phone_verified ?? false);
        $out['account_email'] = $user->email;
        // PRD 259: phone verification is only offered when an SMS
        // provider is actually configured; the UI shows an honest
        // unavailable state otherwise (request endpoint 501s too).
        $out['sms_verification_available'] = $this->smsConfigured();

        return $out;
    }

    private function decrypt(?string $value): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }
        try {
            return Crypt::decryptString($value);
        } catch (\Throwable) {
            return $value; // legacy plaintext row
        }
    }
}
