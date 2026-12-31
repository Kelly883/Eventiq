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
        // Autocommit single UPDATE; clear any inherited aborted
        // connection state first (Neon pooler 25P02 shape).
        \App\Support\AbortedConnectionGuard::clear('account.profile_update', (string) $user->id);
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
            'email_verified' => (bool) ($user->emailVerified || $user->email_verified_at),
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
        \App\Support\AbortedConnectionGuard::clear('account.email_change', (string) $user->id);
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

        // Autocommit conditional claim, no DB::transaction +
        // lockForUpdate (aborts SQLSTATE 25P02 on the Neon
        // PgBouncer transaction-mode pooler). The claim UPDATE
        // only lands while the row still holds this exact pending
        // token hash, unexpired — so the token is single-use even
        // under concurrent submissions, and a newer change-email
        // request superseding the pending address wins.
        \App\Support\AbortedConnectionGuard::clear('account.email_verify', (string) $user->id);
        $fresh = User::whereKey($user->id)->firstOrFail();
        $tokenHash = hash('sha256', $validated['token']);

        $valid = ! empty($fresh->pending_email)
            && ! empty($fresh->pending_email_token_hash)
            && hash_equals((string) $fresh->pending_email_token_hash, $tokenHash)
            && $fresh->pending_email_expires_at
            && $fresh->pending_email_expires_at->isFuture();

        if (! $valid) {
            throw ValidationException::withMessages(['token' => 'This verification link is invalid or has expired.']);
        }

        // Re-check uniqueness at apply time (race: someone else
        // registered/verified the address in the meantime). The
        // unique index is the final arbiter at claim time below.
        $taken = User::whereRaw('LOWER(email) = ?', [strtolower($fresh->pending_email)])
            ->where('id', '!=', $fresh->id)
            ->exists();
        if ($taken) {
            throw ValidationException::withMessages(['email' => 'That email address is already in use.']);
        }

        // Outstanding password-reset links were mailed to the old
        // address; kill them before the address changes (the User
        // updating hook cannot fire for a query-builder claim).
        // If the claim then loses a race, the user simply
        // re-requests a reset link — never the reverse ordering,
        // which could leave a live link to the old mailbox.
        \App\Models\PasswordResetToken::where('userId', $fresh->id)
            ->whereNull('usedAt')
            ->update(['usedAt' => now()]);

        try {
            $claimed = User::whereKey($fresh->id)
                ->where('pending_email', $fresh->pending_email)
                ->where('pending_email_token_hash', $tokenHash)
                ->where('pending_email_expires_at', '>', now())
                ->update([
                    'email' => $fresh->pending_email,
                    'emailVerified' => true,
                    'email_verified_at' => now(),
                    'pending_email' => null,
                    'pending_email_token_hash' => null,
                    'pending_email_expires_at' => null,
                ]);
        } catch (\Illuminate\Database\QueryException $e) {
            // Unique-index race on the new address.
            if (in_array((string) $e->getCode(), ['23505', '23000'], true)
                || str_contains($e->getMessage(), 'users_email_unique')
                || str_contains($e->getMessage(), 'users_email_lower_unique')) {
                throw ValidationException::withMessages(['email' => 'That email address is already in use.']);
            }
            throw $e;
        }
        if ($claimed !== 1) {
            throw ValidationException::withMessages(['token' => 'This verification link is invalid or has expired.']);
        }

        return response()->json(['data' => $this->profilePayload($fresh->fresh())]);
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

        \App\Support\AbortedConnectionGuard::clear('account.password_change', (string) $user->id);
        // must_change_password is migration-guaranteed
        // (2026_12_19_000001); no Schema probe in the submit path.
        // Autocommit save; the User updating hook invalidates
        // outstanding password-reset links in its own statement.
        $changedAt = now();
        $user->forceFill([
            'passwordHash' => Hash::make($validated['password']),
            'password_changed_at' => $changedAt,
            'must_change_password' => false,
        ])->save();

        // Revoke every OTHER session; the current one stays logged in.
        // BearerTokenAuth rejects sessions predating
        // password_changed_at, so stamp the current session's
        // credential_validated_at with the change instant. createdAt
        // must NOT move: it anchors the absolute-lifetime cap in
        // Session::recordActivity(), and refreshing it here extended
        // the cap on every password change (2026-12-30).
        $others = $user->sessions()->whereNull('revokedAt');
        if ($currentSession) {
            $others->where('id', '!=', $currentSession->id);
            $currentSession->forceFill(['credential_validated_at' => $changedAt])->saveQuietly();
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
        // Conditional claim: idempotent under concurrent revokes.
        \App\Support\AbortedConnectionGuard::clear('account.session_revoke', (string) $request->user()->id);
        $request->user()->sessions()->where('id', $id)
            ->whereNull('revokedAt')
            ->update(['revokedAt' => now()]);

        return response()->json(['message' => 'Session revoked.']);
    }

    /**
     * Revoke Sanctum personal access tokens (best-effort with
     * one retry; the custom sessions table is the real session
     * store and is revoked fail-closed by callers first).
     */
    private function revokeSanctumTokens(User $user, $exceptId = null): void
    {
        if (! method_exists($user, 'tokens')) {
            return;
        }
        // No Schema introspection and no enclosing transaction:
        // personal_access_tokens is migration-guaranteed and
        // tokenable_id was converged to varchar on Postgres
        // (2026_12_19_000001). Autocommit means a caught 22P02
        // from a legacy bigint column cannot poison later
        // statements (25P02). Callers invoke this only after the
        // primary change (password/2FA/deletion) has landed and
        // custom sessions are already revoked, so a PAT failure
        // must not 500 the landed change: retry once after
        // clearing aborted connection state, then log.
        $delete = function () use ($user, $exceptId) {
            $tokens = $user->tokens();
            if ($exceptId) {
                $tokens->where('id', '!=', $exceptId);
            }
            $tokens->delete();
        };
        try {
            $delete();
        } catch (\Illuminate\Database\QueryException $e) {
            if ((string) $e->getCode() === '22P02') {
                return; // legacy bigint tokenable_id: no PAT can exist
            }
            try {
                \App\Support\AbortedConnectionGuard::clear('account.pat_revoke', (string) $user->id);
                $delete();
            } catch (\Throwable) {
                \Illuminate\Support\Facades\Log::error('account: PAT revocation failed', [
                    'user_id' => $user->id, 'error' => $e->getMessage(),
                ]);
            }
        }
    }

    private function currentSession(Request $request): ?Session
    {
        $session = $request->attributes->get('auth_session');
        if ($session instanceof Session) {
            return $session;
        }

        $plain = $request->bearerToken();
        if ($plain) {
            if (! str_contains($plain, '|')) {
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

        \App\Support\AbortedConnectionGuard::clear('account.notification_preferences', (string) $request->user()->id);
        $prefs = DeliveryPreferences::firstOrCreateForUser($request->user()->id);
        $updates = [];
        foreach ($validated as $name => $value) {
            // All mapped columns are migration-guaranteed
            // (email_* via 2026_12_18_000005); no Schema probe.
            $updates[self::PREFERENCE_MAP[$name]] = (bool) $value;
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
     *    notification/dashboard/accessibility/language preferences
     *    deleted, saved payment methods and device tokens deleted,
     *    roles/permissions detached, organizer profile unpublished
     *    + anonymized with its API keys revoked and webhooks
     *    disabled, newsletter subscription and follows deleted,
     *    analytics buyer_email anonymized (audit 2026-12-30
     *    #20/#21). two_factor_* retention is the owner Kelechi's
     *    pending decision (partial #21) and is deliberately not
     *    cleared here until he decides clear-vs-retain.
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

            // payouts is migration-guaranteed; no Schema probe.
            $hasActivePayout = Payout::where('organizer_id', $organizer->id)
                ->whereIn('status', ['pending', 'calculated', 'approved', 'processing'])
                ->exists();
            if ($hasActivePayout) {
                return response()->json([
                    'message' => 'You have payouts still in progress. Wait for them to settle before deleting your account.',
                ], 422);
            }
        }

        // Autocommit sequence, no DB::transaction + lockForUpdate
        // (aborts SQLSTATE 25P02 on the Neon PgBouncer
        // transaction-mode pooler) and no Schema introspection —
        // every table/column below is migration-guaranteed.
        // Blockers were checked above, before any write. Every
        // statement is idempotent and the user row is anonymized
        // LAST as the commit point: if any earlier step fails the
        // password still works and the user can simply retry the
        // deletion, whereas anonymizing first could strand PII
        // behind a scrambled password with no way back in.
        \App\Support\AbortedConnectionGuard::clear('account.destroy', (string) $user->id);
        $anonEmail = 'deleted+' . $user->id . '@deleted.invalid';

        $originalEmail = $user->email;

        Favorite::where('user_id', $user->id)->delete();
        DeliveryPreferences::where('user_id', $user->id)->forceDelete();
        DB::table('user_dashboard_preferences')->where('user_id', $user->id)->delete();
        DB::table('push_notification_devices')->where('user_id', $user->id)->delete();
        DB::table('payment_methods')->where('user_id', $user->id)->delete();
        // Audit 2026-12-30 #20/#21: remaining PII stores that used
        // to survive deletion.
        DB::table('accessibility_preferences')->where('user_id', $user->id)->delete();
        DB::table('localization_preferences')->where('user_id', $user->id)->delete();
        if ($originalEmail) {
            DB::table('newsletter_subscribers')
                ->whereRaw('LOWER(email) = ?', [mb_strtolower(trim((string) $originalEmail))])
                ->delete();
            DB::table('analytics_sales_timeline')
                ->whereRaw('LOWER(buyer_email) = ?', [mb_strtolower(trim((string) $originalEmail))])
                ->update(['buyer_email' => $anonEmail]);
        }
        DB::table('organizer_follows')->where('user_id', $user->id)->delete();

        if ($organizer) {
            // Revoke developer credentials first: a deleted
            // organizer's API keys/webhooks must not keep acting.
            DB::table('api_keys')
                ->where('organizer_id', $organizer->id)
                ->whereNull('revoked_at')
                ->update(['revoked_at' => now()]);
            DB::table('webhooks')
                ->where('organizer_id', $organizer->id)
                ->where('status', 'active')
                ->update(['status' => 'disabled']);
            DB::table('organizer_follows')->where('organizer_id', $organizer->id)->delete();

            // Unpublish + anonymize the public profile. The row
            // itself is retained (not soft-deleted) so historical
            // events/payouts keep their organizer reference; with
            // isPublic off the profile 404s for everyone but the
            // (now deleted) owner, and no identity/contact data
            // remains on it. KYC/KYB hashes and payout codes are
            // retained for AML/duplicate-identity and financial
            // records, as with orders/payments below.
            $organizer->forceFill([
                'displayName' => 'Deleted organizer',
                'bio' => null,
                'avatarUrl' => null,
                'email' => null,
                'phone' => null,
                'website' => null,
                'socialLinks' => null,
                'brandingColors' => null,
                'notificationPreferences' => null,
                'bank_account_name' => null,
                'isPublic' => false,
                'emailPublic' => false,
                'phonePublic' => false,
                'hideSocialLinks' => true,
                'hideBrandingColors' => true,
            ])->save();
        }

        // Detach roles/permissions: a deleted account must not
        // retain privilege pivots (also stops it counting toward
        // the admin-bootstrap limit).
        $user->roles()->detach();
        $user->permissions()->detach();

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
        DB::table('payments')->where('user_id', $user->id)
            ->update(['customer_email' => $anonEmail]);

        // Session revocation must still happen before the commit
        // point; PAT revocation is best-effort with retry (see
        // revokeSanctumTokens) so it cannot strand a half-deleted
        // account behind a 500.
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
            'role' => 'attendee',
            'role_id' => null,
            'anonymized_at' => now(),
        ])->save();

        return response()->json(['message' => 'Your account has been deleted.']);
    }
}
