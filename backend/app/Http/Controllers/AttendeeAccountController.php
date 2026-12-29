<?php

namespace App\Http\Controllers;

use App\Features\admin\Support\AdminGuard;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payouts\Models\Payout;
use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Models\Event;
use App\Models\Favorite;
use App\Models\Session;
use App\Models\User;
use App\Notifications\EmailChangeVerification;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Attendee account API (/api/users/me/*). Bearer auth; the user is
 * always taken from the token — no user id is ever accepted from the
 * client, so every endpoint is IDOR-safe by construction.
 *
 * Canonical notification-preference names (frontend contract):
 *   email_ticket_updates, email_event_reminders, email_marketing,
 *   push_notifications_enabled (master), push_ticket_updates,
 *   push_event_reminders, push_checkin_alerts, push_marketing
 * Push names map internally onto the existing delivery_preferences
 * columns push_order_confirmation / push_event_reminder /
 * push_promotional_offers.
 */
class AttendeeAccountController extends Controller
{
    /** Canonical API name => delivery_preferences column. */
    private const PREFERENCE_MAP = [
        'email_ticket_updates' => 'email_ticket_updates',
        'email_event_reminders' => 'email_event_reminders',
        'email_marketing' => 'email_marketing',
        'push_notifications_enabled' => 'push_notifications_enabled',
        'push_ticket_updates' => 'push_order_confirmation',
        'push_event_reminders' => 'push_event_reminder',
        'push_checkin_alerts' => 'push_checkin_alert',
        'push_marketing' => 'push_promotional_offers',
    ];

    private const PREFERENCE_DEFAULTS = [
        'email_ticket_updates' => true,
        'email_event_reminders' => true,
        'email_marketing' => false,
        'push_notifications_enabled' => true,
        'push_ticket_updates' => true,
        'push_event_reminders' => true,
        'push_checkin_alerts' => true,
        'push_marketing' => false,
    ];

    // ------------------------------------------------------------- profile

    public function profile(Request $request): JsonResponse
    {
        return response()->json(['data' => $this->profilePayload($request->user())]);
    }

    public function updateProfile(Request $request): JsonResponse
    {
        // Allowlist only: role/commissionRate/status/email/etc. in the
        // payload are ignored, never applied.
        $validated = $request->validate([
            'name' => ['sometimes', 'string', 'min:2', 'max:255'],
            'phone' => ['sometimes', 'nullable', 'string', 'max:32', 'regex:/^[+0-9][0-9\s\-()]*$/'],
        ]);

        $user = $request->user();
        $user->forceFill($validated)->save();

        return response()->json(['data' => $this->profilePayload($user->fresh())]);
    }

    public function uploadAvatar(Request $request): JsonResponse
    {
        $request->validate([
            'avatar' => ['required', 'file', 'image', 'mimes:jpeg,png,webp', 'max:5120'],
        ]);

        $user = $request->user();
        $file = $request->file('avatar');
        $info = @getimagesize($file->getRealPath());
        if (! $info || ($info[0] * $info[1]) > 16000000) {
            throw \Illuminate\Validation\ValidationException::withMessages(['avatar' => ['Image dimensions are too large.']]);
        }
        try {
            $scanResult = app(\App\Services\VirusScanning\VirusScanner::class)->scan($file);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::error('Avatar virus scan failed, rejecting upload', ['error' => $e->getMessage()]);

            return response()->json(['message' => 'Security scan failed. Upload rejected.'], 503);
        }
        if ($scanResult->scannerEngine === 'unavailable') {
            return response()->json(['message' => 'Security scan unavailable. Upload rejected.'], 503);
        }
        if (! $scanResult->isClean) {
            return response()->json(['message' => 'File failed security scan. Upload rejected.'], 422);
        }

        // Re-encode to strip EXIF/GPS and any appended payload.
        $src = @imagecreatefromstring(file_get_contents($file->getRealPath()));
        if (! $src) {
            throw \Illuminate\Validation\ValidationException::withMessages(['avatar' => ['Invalid image.']]);
        }
        $scale = min(1, 400 / max($info[0], $info[1]));
        $dst = imagescale($src, max(1,(int)($info[0]*$scale)), max(1,(int)($info[1]*$scale)));
        ob_start(); $encoded = imagejpeg($dst ?: $src, null, 85); $bytes = ob_get_clean();
        // Fail closed: never fall back to the original bytes.
        if (!$encoded || $bytes === false || $bytes === '') {
            throw \Illuminate\Validation\ValidationException::withMessages(['avatar' => ['Invalid image.']]);
        }
        $ext = 'jpg';
        $path = 'avatars/' . $user->id . '/' . time() . '_' . Str::random(8) . '.' . $ext;

        // Same storage pattern as organizer avatar/banner uploads:
        // S3 when configured, otherwise the public disk.
        $disk = \App\Support\ObjectStorage::publicDisk();

        $disk->put($path, $bytes, 'public');
        try {
            $avatarUrl = $disk->url($path);
        } catch (\Throwable) {
            $avatarUrl = $path;
        }

        $old = $user->avatar_url ?? null;
        $user->forceFill(['avatar_url' => $avatarUrl])->save();

        if ($old && preg_match('#(avatars/[^?]+)$#', (string) parse_url($old, PHP_URL_PATH), $m)) {
            try {
                if ($m[1] !== $path) {
                    $disk->delete($m[1]);
                }
            } catch (\Throwable) {
                // Old-file cleanup must not fail the upload.
            }
        }

        return response()->json(['data' => $this->profilePayload($user->fresh())]);
    }

    private function profilePayload(User $user): array
    {
        $roles = [];
        try {
            $roles = $user->roles()->pluck('name')->all();
        } catch (\Throwable) {
            $roles = [];
        }
        if ($roles === [] && ! empty($user->role)) {
            $roles = [$user->role];
        }

        return [
            'id' => $user->id,
            'name' => $user->name,
            'email' => $user->email,
            'phone' => $user->phone ?? null,
            'avatar_url' => $user->avatar_url ?? null,
            'email_verified_at' => $user->email_verified_at?->toIso8601String(),
            'created_at' => $user->created_at?->toIso8601String(),
            'roles' => array_values($roles),
        ];
    }

    // -------------------------------------------------------- email change

    public function changeEmail(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'email' => ['required', 'string', 'email', 'max:255'],
            'password' => ['required', 'string'],
        ]);

        $user = $request->user();
        if (! Hash::check($validated['password'], $user->passwordHash)) {
            throw ValidationException::withMessages(['password' => 'Current password is incorrect.']);
        }


        $newEmail = strtolower(trim($validated['email']));
        if ($newEmail === strtolower((string) $user->email)) {
            throw ValidationException::withMessages(['email' => 'That is already your email address.']);
        }
        $taken = User::whereRaw('LOWER(email) = ?', [$newEmail])
            ->where('id', '!=', $user->id)
            ->exists();
        if ($taken) {
            throw ValidationException::withMessages(['email' => 'That email address is already in use.']);
        }

        $plainToken = Str::random(64);
        $user->forceFill([
            'pending_email' => $newEmail,
            'pending_email_token_hash' => hash('sha256', $plainToken),
            'pending_email_expires_at' => now()->addMinutes(60),
        ])->save();

        // Sent to the pending address, not the current one. The
        // current email stays in force until verification succeeds.
        Notification::route('mail', $newEmail)->notify(new EmailChangeVerification($plainToken));

        return response()->json([
            'message' => 'Verification email sent. Your email will change once you verify the new address.',
        ]);
    }

    public function verifyEmail(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'token' => ['required', 'string', 'max:256'],
        ]);

        $user = $request->user();

        $result = DB::transaction(function () use ($user, $validated) {
            $locked = User::whereKey($user->id)->lockForUpdate()->firstOrFail();

            $valid = ! empty($locked->pending_email)
                && ! empty($locked->pending_email_token_hash)
                && hash_equals((string) $locked->pending_email_token_hash, hash('sha256', $validated['token']))
                && $locked->pending_email_expires_at
                && $locked->pending_email_expires_at->isFuture();

            if (! $valid) {
                return null;
            }

            // Re-check uniqueness at apply time (race: someone else
            // registered/verified the address in the meantime).
            $taken = User::whereRaw('LOWER(email) = ?', [strtolower($locked->pending_email)])
                ->where('id', '!=', $locked->id)
                ->exists();
            if ($taken) {
                return 'taken';
            }

            $locked->forceFill([
                'email' => $locked->pending_email,
                'emailVerified' => true,
                'email_verified_at' => now(),
                'pending_email' => null,
                'pending_email_token_hash' => null,
                'pending_email_expires_at' => null,
            ])->save();

            return $locked;
        });

        if ($result === 'taken') {
            throw ValidationException::withMessages(['email' => 'That email address is already in use.']);
        }
        if ($result === null) {
            throw ValidationException::withMessages(['token' => 'This verification link is invalid or has expired.']);
        }

        return response()->json(['data' => $this->profilePayload($result->fresh())]);
    }

    // ------------------------------------------------------------ password

    public function changePassword(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'current_password' => ['required', 'string'],
            'password' => ['required', 'string', 'min:8', 'max:72', 'confirmed'],
        ]);

        $user = $request->user();
        if (! Hash::check($validated['current_password'], $user->passwordHash)) {
            throw ValidationException::withMessages(['current_password' => 'Current password is incorrect.']);
        }

        $currentSession = $this->currentSession($request);

        $fill = [
            'passwordHash' => Hash::make($validated['password']),
            'password_changed_at' => now(),
        ];
        if (\Illuminate\Support\Facades\Schema::hasColumn('users', 'must_change_password')) {
            $fill['must_change_password'] = false;
        }
        $user->forceFill($fill)->save();

        // Revoke every OTHER session; the current one stays logged in.
        // Note: BearerTokenAuth also rejects sessions created before
        // password_changed_at, so refresh the current session's
        // createdAt to keep it valid after the change.
        $others = $user->sessions()->whereNull('revokedAt');
        if ($currentSession) {
            $others->where('id', '!=', $currentSession->id);
            $currentSession->forceFill(['createdAt' => now()])->saveQuietly();
        }
        $others->update(['revokedAt' => now()]);

        $this->revokeSanctumTokens($user, $user->currentAccessToken()?->id ?? null);

        return response()->json(['message' => 'Password updated. Other sessions have been signed out.']);
    }

    // ------------------------------------------------------------ sessions

    public function sessions(Request $request): JsonResponse
    {
        $user = $request->user();
        $current = $this->currentSession($request);

        $sessions = $user->sessions()
            ->whereNull('revokedAt')
            ->where('expiresAt', '>', now())
            ->orderByDesc('createdAt')
            ->get()
            ->map(fn (Session $s) => [
                'id' => $s->id,
                'device_name' => $s->device_name ?? null,
                'ip_address' => $s->ip_address ?? null,
                'user_agent' => $s->user_agent ?? null,
                'last_used_at' => $s->lastActivityAt?->toIso8601String(),
                'created_at' => $s->createdAt?->toIso8601String(),
                'is_current' => $current !== null && (string) $s->id === (string) $current->id,
            ]);

        return response()->json(['data' => $sessions]);
    }

    public function destroySession(Request $request, string $id): JsonResponse
    {
        // Non-UUID ids are a routing-level 404 on Postgres (uuid PK),
        // never a 500. Other users' sessions are indistinguishable
        // from nonexistent ones.
        if (! Str::isUuid($id)) {
            return response()->json(['message' => 'Session not found.'], 404);
        }

        $session = $request->user()->sessions()->where('id', $id)->first();
        if (! $session) {
            return response()->json(['message' => 'Session not found.'], 404);
        }

        // Deleting the current session is allowed and means logout.
        if ($session->revokedAt === null) {
            $session->revoke();
        }

        return response()->json(['message' => 'Session revoked.']);
    }

    /**
     * Revoke Sanctum personal access tokens. On Postgres the
     * personal_access_tokens.tokenable_id column is bigint while
     * users.id is uuid, so no Sanctum token can exist for a user
     * there and the delete itself raises 22P02 — tolerate exactly
     * that (the custom sessions table is the real session store).
     */
    private function revokeSanctumTokens(User $user, $exceptId = null): void
    {
        if (! method_exists($user, 'tokens')) {
            return;
        }
        // Check BEFORE issuing the delete: inside the deletion
        // transaction a caught 22P02 would still abort the whole
        // transaction (25P02) on Postgres.
        if (DB::getDriverName() === 'pgsql'
            && Schema::hasTable('personal_access_tokens')
            && in_array(Schema::getColumnType('personal_access_tokens', 'tokenable_id'), ['bigint', 'integer', 'int8', 'int4'], true)) {
            return;
        }
        try {
            $tokens = $user->tokens();
            if ($exceptId) {
                $tokens->where('id', '!=', $exceptId);
            }
            $tokens->delete();
        } catch (\Illuminate\Database\QueryException $e) {
            if ((string) $e->getCode() !== '22P02') {
                throw $e;
            }
        }
    }

    private function currentSession(Request $request): ?Session
    {
        $session = $request->attributes->get('auth_session');
        if ($session instanceof Session) {
            return $session;
        }

        $header = (string) $request->header('Authorization', '');
        if (str_starts_with($header, 'Bearer ')) {
            $plain = substr($header, 7);
            if ($plain !== '' && ! str_contains($plain, '|')) {
                return Session::where('token', hash('sha256', $plain))
                    ->where('userId', $request->user()?->id)
                    ->first();
            }
        }

        return null;
    }

    // -------------------------------------------------------------- orders

    public function orders(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);
        $perPage = (int) ($validated['per_page'] ?? 20);

        $orders = Order::where('user_id', $request->user()->id)
            ->with(['event' => fn ($q) => $q->withoutEagerLoads()
                ->select(['id', 'title', 'start_datetime', 'deleted_at'])])
            ->withCount('tickets')
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->paginate($perPage);

        return response()->json([
            'data' => $orders->getCollection()->map(fn (Order $o) => $this->orderPayload($o))->all(),
            'meta' => [
                'current_page' => $orders->currentPage(),
                'last_page' => $orders->lastPage(),
                'per_page' => $orders->perPage(),
                'total' => $orders->total(),
            ],
        ]);
    }

    private function orderPayload(Order $order): array
    {
        return [
            'id' => $order->id,
            'reference' => $order->payment_intent_id ?: (string) $order->id,
            'event' => $order->event ? [
                'id' => $order->event->id,
                'title' => $order->event->title,
                'starts_at' => $order->event->start_datetime?->toIso8601String(),
            ] : null,
            'total' => (float) ($order->total_amount ?? 0),
            'currency' => $order->currency ?: 'NGN',
            'status' => $order->status,
            'ticket_count' => (int) ($order->tickets_count ?? 0),
            'created_at' => $order->created_at?->toIso8601String(),
        ];
    }

    // -------------------------------------------------------------- export

    public function export(Request $request): JsonResponse
    {
        $user = $request->user();

        $orders = Order::where('user_id', $user->id)
            ->with(['event' => fn ($q) => $q->withoutEagerLoads()
                ->select(['id', 'title', 'start_datetime', 'deleted_at'])])
            ->withCount('tickets')
            ->orderByDesc('created_at')
            ->limit(1000)
            ->get()
            ->map(fn (Order $o) => $this->orderPayload($o))
            ->all();

        $tickets = Ticket::where('user_id', $user->id)
            ->orderByDesc('created_at')
            ->limit(1000)
            ->get(['id', 'ticket_id', 'status', 'event_id', 'order_id', 'attendee_name', 'attendee_email', 'checked_in', 'checked_in_at', 'created_at'])
            ->map(fn (Ticket $t) => [
                'id' => $t->id,
                'ticket_id' => $t->ticket_id,
                'status' => $t->status,
                'event_id' => $t->event_id,
                'order_id' => $t->order_id,
                'attendee_name' => $t->attendee_name,
                'attendee_email' => $t->attendee_email,
                'checked_in' => (bool) $t->checked_in,
                'checked_in_at' => $t->checked_in_at?->toIso8601String(),
                'created_at' => $t->created_at?->toIso8601String(),
            ])->all();

        $favorites = Favorite::where('user_id', $user->id)
            ->with(['event' => fn ($q) => $q->withoutEagerLoads()
                ->select(['id', 'title', 'start_datetime', 'venue_name', 'status', 'is_public', 'deleted_at'])])
            ->latest()
            ->get()
            ->map(fn (Favorite $f) => [
                'id' => $f->id,
                'event_id' => $f->event_id,
                'event_title' => $f->event?->title,
                'created_at' => $f->created_at?->toIso8601String(),
            ])->all();

        // No secrets: no password hash, tokens, QR secrets, payment
        // authorization codes or PAN anywhere in this payload.
        return response()->json([
            'profile' => $this->profilePayload($user),
            'orders' => $orders,
            'tickets' => $tickets,
            'favorites' => $favorites,
            'preferences' => $this->preferencesPayload($user),
        ])->header('Content-Disposition', 'attachment; filename="eventiq-account-export.json"');
    }

    // ---------------------------------------------------- notification prefs

    public function notificationPreferences(Request $request): JsonResponse
    {
        return response()->json(['data' => $this->preferencesPayload($request->user())]);
    }

    public function updateNotificationPreferences(Request $request): JsonResponse
    {
        $rules = [];
        foreach (array_keys(self::PREFERENCE_MAP) as $name) {
            $rules[$name] = ['sometimes', 'boolean'];
        }
        $validated = $request->validate($rules);

        $prefs = DeliveryPreferences::firstOrCreateForUser($request->user()->id);
        $updates = [];
        foreach ($validated as $name => $value) {
            $column = self::PREFERENCE_MAP[$name];
            // Guarded: email_* columns arrive with the 2026_12_18_000005
            // migration; never 500 if it has not run yet.
            if (Schema::hasColumn('delivery_preferences', $column)) {
                $updates[$column] = (bool) $value;
            }
        }
        // Master-switch trap fix: enabling any push category must
        // re-enable push_notifications_enabled, otherwise a stale
        // master=false silently swallows every category the user
        // just turned on. (No blanket backfill: an explicit master
        // off with untouched categories stays off.)
        foreach (['push_ticket_updates', 'push_event_reminders', 'push_checkin_alerts', 'push_marketing'] as $name) {
            if (! empty($validated[$name]) && ($validated['push_notifications_enabled'] ?? true)) {
                $updates['push_notifications_enabled'] = true;
            }
        }
        if ($updates !== []) {
            $prefs->forceFill($updates)->save();
        }

        return response()->json(['data' => $this->preferencesPayload($request->user(), $prefs->fresh())]);
    }

    private function preferencesPayload(User $user, ?DeliveryPreferences $prefs = null): array
    {
        $prefs ??= DeliveryPreferences::firstOrCreateForUser($user->id);

        $out = [];
        foreach (self::PREFERENCE_MAP as $name => $column) {
            $value = $prefs->getAttribute($column);
            $out[$name] = $value === null
                ? self::PREFERENCE_DEFAULTS[$name]
                : (bool) $value;
        }

        return $out;
    }

    // ------------------------------------------------------------ deletion

    /**
     * Account deletion retention rules:
     *  - Blocked (422) while the user is an organizer with upcoming
     *    (not cancelled/archived, not yet ended) events or payouts in
     *    pending/calculated/approved/processing — money/events must
     *    be settled first.
     *  - Otherwise the account is anonymized in place: name/email/
     *    phone/avatar/password replaced, status=deleted, all
     *    sessions + Sanctum tokens revoked, favorites and
     *    notification/dashboard preferences deleted, saved payment
     *    methods and device tokens deleted.
     *  - Orders, payments and tickets are PRESERVED for financial/
     *    tax records with their PII fields anonymized (billing and
     *    attendee name/email/phone, payment customer email).
     */
    public function destroy(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'password' => ['required', 'string'],
        ]);

        $user = $request->user();
        if (! Hash::check($validated['password'], $user->passwordHash)) {
            throw ValidationException::withMessages(['password' => 'Current password is incorrect.']);
        }

// Pentest fix: the last active admin/superadmin cannot
        // self-delete into a permanent lockout (bootstrap counts
        // role holders, so there is no self-service recovery).
        if ($user->isAdmin() && ($error = AdminGuard::lockoutError($user))) {
            return response()->json([
                'message' => $error.' Transfer admin access before deleting your account.',
            ], 422);
        }

        $organizer = $user->organizer()->first();
        if ($organizer) {
            $hasUpcoming = Event::where('organizer_id', $organizer->id)
                ->whereNotIn('status', ['cancelled', 'archived'])
                ->whereRaw('COALESCE(end_datetime, start_datetime) > ?', [now()->toDateTimeString()])
                ->exists();
            if ($hasUpcoming) {
                return response()->json([
                    'message' => 'You have upcoming events. Cancel or complete them before deleting your account.',
                ], 422);
            }

            if (Schema::hasTable('payouts')) {
                $hasActivePayout = Payout::where('organizer_id', $organizer->id)
                    ->whereIn('status', ['pending', 'calculated', 'approved', 'processing'])
                    ->exists();
                if ($hasActivePayout) {
                    return response()->json([
                        'message' => 'You have payouts still in progress. Wait for them to settle before deleting your account.',
                    ], 422);
                }
            }
        }

        DB::transaction(function () use ($user) {
            $anonEmail = 'deleted+' . $user->id . '@deleted.invalid';

            Favorite::where('user_id', $user->id)->delete();
            DeliveryPreferences::where('user_id', $user->id)->forceDelete();
            if (Schema::hasTable('user_dashboard_preferences')) {
                DB::table('user_dashboard_preferences')->where('user_id', $user->id)->delete();
            }
            if (Schema::hasTable('push_notification_devices')) {
                DB::table('push_notification_devices')->where('user_id', $user->id)->delete();
            }
            if (Schema::hasTable('payment_methods')) {
                DB::table('payment_methods')->where('user_id', $user->id)->delete();
            }

            // Preserve financial records, anonymize their PII.
            Order::where('user_id', $user->id)->update([
                'billing_name' => 'Deleted user',
                'billing_email' => $anonEmail,
                'billing_phone' => null,
            ]);
            Ticket::where('user_id', $user->id)->update([
                'attendee_name' => 'Deleted user',
                'attendee_email' => $anonEmail,
            ]);
            if (Schema::hasTable('payments') && Schema::hasColumn('payments', 'customer_email')) {
                DB::table('payments')->where('user_id', $user->id)
                    ->update(['customer_email' => $anonEmail]);
            }

            $user->sessions()->whereNull('revokedAt')->update(['revokedAt' => now()]);
            $this->revokeSanctumTokens($user);

            $user->forceFill([
                'name' => 'Deleted user',
                'email' => $anonEmail,
                'phone' => null,
                'avatar_url' => null,
                'passwordHash' => Hash::make(Str::random(64)),
                'password_changed_at' => now(),
                'emailVerified' => false,
                'email_verified_at' => null,
                'pending_email' => null,
                'pending_email_token_hash' => null,
                'pending_email_expires_at' => null,
                'status' => 'deleted',
                'anonymized_at' => now(),
            ])->save();
        });

        return response()->json(['message' => 'Your account has been deleted.']);
    }
}
