<?php

namespace App\Features\OrganizerProfile\Controllers;

use App\Http\Resources\OrganizerPublicResource;
use App\Http\Resources\OrganizerPrivateResource;
use App\Models\Organizer;
use App\Models\Event;
use App\Features\OrganizerProfile\Requests\UpdateOrganizerProfileRequest;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\OrganizerProfile\Models\OrganizerFollow;
use App\Http\Controllers\Controller;
use App\Mail\OrganizerContactMessage;
use Illuminate\Support\Facades\Mail;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpFoundation\Response;

class OrganizerProfileController extends Controller
{
    public function __construct(private AuditLogService $auditLogService) {}

    /**
     * GET /api/organizers/:organizerId — Public, isPublic check, getPublicProfile
     * Rate limit 20/min per IP
     */
    public function show(Request $request, $id)
    {
        $organizer = Organizer::with('user')->find($id);

        if (!$organizer) {
            return response()->json(['message' => 'Organizer not found'], 404);
        }

        // Manual isPublic check (policy also covers this, but keep explicit for clarity and to avoid Gate confusion with multiple Organizer policies)
        if (!$organizer->isPublic) {
            $user = $request->user();
            $ownerId = $organizer->user_id ?? $organizer->userId;
            if (!$user || $user->id !== $ownerId) {
                return response()->json(['message' => 'Organizer not found'], 404);
            }
        }

        $profile = $organizer->getPublicProfile();
        // Step 192: real follower count + whether the (optionally
        // authenticated) caller follows this organizer.
        $profile['followerCount'] = OrganizerFollow::where('organizer_id', $organizer->id)->count();
        $viewer = $request->user();
        $profile['isFollowing'] = $viewer
            ? OrganizerFollow::where('organizer_id', $organizer->id)
                ->where('user_id', $viewer->id)->exists()
            : false;
        $profile['isOwner'] = $viewer
            && (string) $viewer->id === (string) ($organizer->user_id ?? $organizer->userId);

        return response()->json([
            'data' => $profile,
        ], Response::HTTP_OK);
    }

    /**
     * GET /api/organizers/:organizerId/events — Public, pagination, status filter
     * Query: status=upcoming|past, limit=20 max 100, offset=0
     * Rate limit 20/min per IP
     */
    public function events(Request $request, $id)
    {
        $organizer = Organizer::find($id);
        if (!$organizer) {
            return response()->json(['message' => 'Organizer not found'], 404);
        }

        if (!$organizer->isPublic) {
            $user = $request->user();
            $ownerId = $organizer->user_id ?? $organizer->userId;
            if (!$user || $user->id !== $ownerId) {
                return response()->json(['message' => 'Organizer not found'], 404);
            }
        }

        $validated = $request->validate([
            'status' => 'sometimes|in:upcoming,past',
            'limit' => 'sometimes|integer|min:1|max:100',
            'offset' => 'sometimes|integer|min:0|max:100000',
            // Step 192: category + date-range filters for the profile grid.
            'category' => 'sometimes|string|max:100',
            'from' => 'sometimes|date',
            'to' => 'sometimes|date|after_or_equal:from',
        ]);

        $limit = (int) ($validated['limit'] ?? 20);
        $offset = (int) ($validated['offset'] ?? 0);
        $status = $validated['status'] ?? null;

        // Public endpoint: published + public events only — drafts/
        // cancelled/flagged/private events must never leak here
        // (owners manage those via the authenticated routes).
        $query = Event::where('organizer_id', $organizer->id)
            ->where('status', 'published')
            ->where('is_public', true)
            ->withCount('tickets');

        if ($status === 'upcoming') {
            $query->where('start_datetime', '>', now());
        } elseif ($status === 'past') {
            $query->where('start_datetime', '<=', now());
        }

        if (! empty($validated['category'])) {
            $query->whereRaw('LOWER(events.category) = LOWER(?)', [trim($validated['category'])]);
        }
        if (! empty($validated['from'])) {
            $query->where('start_datetime', '>=', $validated['from']);
        }
        if (! empty($validated['to'])) {
            // Inclusive end date: everything before the following day.
            $query->where('start_datetime', '<', date('Y-m-d', strtotime($validated['to'].' +1 day')));
        }

        $total = (clone $query)->count();
        $events = $query->orderByDesc('start_datetime')->limit($limit)->offset($offset)->get();

        // Map to spec shape
        $mapped = $events->map(function (Event $event) {
            // ticketsAvailable/sold from capacity and tickets relation if exists
            // withCount('tickets') above -- no per-event count query.
            $ticketsSold = (int) ($event->tickets_count ?? 0);
            $ticketsAvailable = max(0, ($event->capacity ?? 0) - $ticketsSold);
            return [
                'id' => $event->id,
                'title' => $event->title,
                'date' => $event->start_datetime ?? $event->created_at,
                'description' => $event->description,
                'thumbnailUrl' => $event->banner_image_url ?? null,
                'ticketsAvailable' => $ticketsAvailable,
                'ticketsSold' => $ticketsSold,
                'category' => $event->category,
            ];
        });

        return response()->json([
            'events' => $mapped,
            'total' => $total,
            'limit' => $limit,
            'offset' => $offset,
        ]);
    }

    /**
     * POST /api/organizers/:id/follow — authenticated, idempotent.
     * Owners cannot follow themselves; private profiles 404 like show().
     */
    public function follow(Request $request, $id)
    {
        $organizer = $this->followableOrganizer($request, $id);
        if ($organizer instanceof \Illuminate\Http\JsonResponse) {
            return $organizer;
        }
        OrganizerFollow::firstOrCreate([
            'user_id' => $request->user()->id,
            'organizer_id' => $organizer->id,
        ]);

        return response()->json(['data' => [
            'isFollowing' => true,
            'followerCount' => OrganizerFollow::where('organizer_id', $organizer->id)->count(),
        ]]);
    }

    /** DELETE /api/organizers/:id/follow — authenticated, idempotent. */
    public function unfollow(Request $request, $id)
    {
        $organizer = Organizer::find($id);
        if (! $organizer) {
            return response()->json(['message' => 'Organizer not found'], 404);
        }
        OrganizerFollow::where('user_id', $request->user()->id)
            ->where('organizer_id', $organizer->id)->delete();

        return response()->json(['data' => [
            'isFollowing' => false,
            'followerCount' => OrganizerFollow::where('organizer_id', $organizer->id)->count(),
        ]]);
    }

    private function followableOrganizer(Request $request, $id): Organizer|\Illuminate\Http\JsonResponse
    {
        $organizer = Organizer::find($id);
        if (! $organizer) {
            return response()->json(['message' => 'Organizer not found'], 404);
        }
        $ownerId = $organizer->user_id ?? $organizer->userId;
        if ((string) $request->user()->id === (string) $ownerId) {
            return response()->json(['message' => 'You cannot follow your own profile.'], 422);
        }
        if (! $organizer->isPublic) {
            return response()->json(['message' => 'Organizer not found'], 404);
        }

        return $organizer;
    }

    /**
     * POST /api/organizers/:id/contact — authenticated + throttled.
     * Delivers to the organizer's address without exposing it; the
     * sender's address is the Reply-To. Replaces the mailto button,
     * which only worked when the organizer published their email.
     */
    public function contact(Request $request, $id)
    {
        $validated = $request->validate([
            'subject' => 'required|string|min:3|max:150',
            'message' => 'required|string|min:10|max:2000',
        ]);
        $organizer = Organizer::with('user')->find($id);
        if (! $organizer || ! $organizer->isPublic) {
            return response()->json(['message' => 'Organizer not found'], 404);
        }
        $recipient = $organizer->email ?: $organizer->user?->email;
        if (! $recipient) {
            return response()->json(['message' => 'This organizer cannot be contacted by email.'], 422);
        }
        $sender = $request->user();
        Mail::to($recipient)->queue(new OrganizerContactMessage(
            senderName: (string) ($sender->name ?: 'Eventiq user'),
            senderEmail: (string) $sender->email,
            messageSubject: $validated['subject'],
            messageBody: $validated['message'],
        ));

        return response()->json(['message' => 'Message sent to the organizer.']);
    }

    /**
     * GET /api/organizers/me — Authenticated, Organizer role, getPrivateProfile
     * 401 if not auth, 403 if not organizer, 404 if no profile
     */
    public function me(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        // Check Organizer role via hasRole or OrganizerPolicy
        $isOrganizer = $user->hasRole('organizer') || $user->hasRole('Organizer') || Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->exists();
        // Also allow admin to view? Spec says 403 if not organizer, so check
        if (!$isOrganizer) {
            // Try policy
            $hasOrganizerRole = $user->roles()->whereIn('name', ['organizer', 'Organizer'])->exists();
            if (!$hasOrganizerRole) {
                return response()->json(['message' => 'Forbidden — organizer role required'], 403);
            }
        }

        $organizer = Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->first();
        if (!$organizer) {
            return response()->json(['message' => 'Organizer profile not found'], 404);
        }

        return response()->json([
            'data' => $organizer->getPrivateProfile(),
            'updatedAt' => $organizer->updated_at?->toIso8601String(),
        ]);
    }

    /**
     * PATCH /api/organizers/me/update — Authenticated, validate, audit, 5/min per user
     */
    public function update(UpdateOrganizerProfileRequest $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $isOrganizer = $user->hasRole('organizer') || $user->hasRole('Organizer') || Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->exists();
        if (!$isOrganizer) {
            $hasOrganizerRole = $user->roles()->whereIn('name', ['organizer', 'Organizer'])->exists();
            if (!$hasOrganizerRole) {
                return response()->json(['message' => 'Forbidden — organizer role required'], 403);
            }
        }

        try {
            return \Illuminate\Support\Facades\DB::transaction(function () use ($request, $user) {
                $organizer = Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->lockForUpdate()->first();
                if (!$organizer) {
                    return response()->json(['message' => 'Organizer profile not found'], 404);
                }

                $validated = $request->validated();
                $oldValues = $organizer->getPrivateProfile();

                $organizer->update($validated);
                $organizer->refresh();

                $newValues = $organizer->getPrivateProfile();

                try {
                    $this->auditLogService->log('profile_updated', 'organizer', $organizer->id, [
                        'oldValue' => $oldValues,
                        'newValue' => $newValues,
                        'updated_fields' => array_keys($validated),
                    ], $user->id);
                } catch (\Throwable $e) {
                }

                return response()->json([
                    'data' => $newValues,
                    'message' => 'Profile updated successfully.',
                ]);
            });
        } catch (\Throwable $e) {
            // PRD 279: never leak exception detail to clients.
            \Illuminate\Support\Facades\Log::error('organizer profile update failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Failed to update profile'], 500);
        }
    }

    /**
     * GET /api/organizers/me/profile-settings — Authenticated organizer.
     * Every returned setting is enforced somewhere: the visibility flags
     * gate getPublicProfile()/show()/events(), and
     * notificationPreferences.ticketSales gates the payment-success
     * organizer notification. Counters are read-only context.
     */
    public function profileSettings(Request $request)
    {
        $resolved = $this->resolveOwnOrganizer($request);
        if ($resolved instanceof \Illuminate\Http\JsonResponse) {
            return $resolved;
        }

        return response()->json(['data' => $this->profileSettingsPayload($resolved)]);
    }

    /**
     * PUT /api/organizers/me/profile-settings — partial update, audited.
     * Only enforced settings are accepted; unknown keys (including the
     * legacy eventReminders/platformUpdates preferences, which have no
     * sender) are ignored rather than stored as theatre.
     */
    public function updateProfileSettings(Request $request)
    {
        $resolved = $this->resolveOwnOrganizer($request);
        if ($resolved instanceof \Illuminate\Http\JsonResponse) {
            return $resolved;
        }
        $organizer = $resolved;
        $user = $request->user();

        $validated = $request->validate([
            'isPublic' => 'sometimes|boolean',
            'emailPublic' => 'sometimes|boolean',
            'phonePublic' => 'sometimes|boolean',
            'hideSocialLinks' => 'sometimes|boolean',
            'hideBrandingColors' => 'sometimes|boolean',
            'notificationPreferences' => 'sometimes|array',
            'notificationPreferences.ticketSales' => 'sometimes|boolean',
        ]);

        $oldValues = $this->profileSettingsPayload($organizer);

        \Illuminate\Support\Facades\DB::transaction(function () use ($organizer, $validated) {
            $locked = Organizer::where('id', $organizer->id)->lockForUpdate()->first() ?? $organizer;

            $updates = collect($validated)->except('notificationPreferences')->all();
            if (array_key_exists('notificationPreferences', $validated)) {
                // Merge so unrelated stored preference keys survive.
                $updates['notificationPreferences'] = array_merge(
                    is_array($locked->notificationPreferences) ? $locked->notificationPreferences : [],
                    $validated['notificationPreferences'],
                );
            }
            if ($updates !== []) {
                $locked->update($updates);
            }
            $organizer->refresh();
        });

        try {
            $this->auditLogService->log('profile_settings_updated', 'organizer', $organizer->id, [
                'oldValue' => $oldValues,
                'newValue' => $this->profileSettingsPayload($organizer),
                'updated_fields' => array_keys($validated),
            ], $user->id);
        } catch (\Throwable $e) {
        }

        return response()->json([
            'data' => $this->profileSettingsPayload($organizer),
            'message' => 'Profile settings updated successfully.',
        ]);
    }


    /**
     * DELETE /api/organizers/me/profile — PRD 306 organizer profile
     * deletion (distinct from account deletion, which stays in account
     * settings). Owner-only via resolveOwnOrganizer. Refuses with 409
     * while the organizer still has published upcoming/ongoing events
     * or unsettled payouts, so tickets and money are never orphaned.
     * Otherwise anonymizes the public profile, removes the organizer
     * role, deletes follows, and soft-deletes the row. Financial
     * records (orders, payments, payouts, events) are never deleted.
     * Requires typed confirmation: {confirmation: "DELETE"}.
     */
    public function destroyProfile(Request $request)
    {
        $resolved = $this->resolveOwnOrganizer($request);
        if ($resolved instanceof \Illuminate\Http\JsonResponse) {
            return $resolved;
        }
        $organizer = $resolved;
        $user = $request->user();

        $validated = $request->validate([
            'confirmation' => ['required', 'string', 'in:DELETE'],
        ], [
            'confirmation.in' => 'Type DELETE to confirm profile deletion.',
        ]);

        return \Illuminate\Support\Facades\DB::transaction(function () use ($organizer, $user) {
            $locked = Organizer::where('id', $organizer->id)->lockForUpdate()->first() ?? $organizer;

            $activeEvents = Event::where('organizer_id', $locked->id)
                ->where('status', 'published')
                ->where(function ($q) {
                    $q->where('end_datetime', '>=', now())
                        ->orWhere(function ($q2) {
                            $q2->whereNull('end_datetime')->where('start_datetime', '>=', now());
                        });
                })
                ->count();

            $pendingPayouts = 0;
            if (\Illuminate\Support\Facades\Schema::hasTable('payouts')) {
                $pendingPayouts += \Illuminate\Support\Facades\DB::table('payouts')
                    ->where('organizer_id', $locked->id)
                    ->whereIn('status', ['pending', 'calculated', 'approved', 'processing'])
                    ->count();
            }
            if (\Illuminate\Support\Facades\Schema::hasTable('organizer_payouts')) {
                $pendingPayouts += \Illuminate\Support\Facades\DB::table('organizer_payouts')
                    ->where('organizer_id', $locked->id)
                    ->whereIn('status', ['initiated', 'pending', 'processing', 'refund_pending'])
                    ->count();
            }

            if ($activeEvents > 0 || $pendingPayouts > 0) {
                $blockers = [];
                if ($activeEvents > 0) {
                    $blockers[] = "{$activeEvents} published upcoming event(s) must finish or be cancelled first";
                }
                if ($pendingPayouts > 0) {
                    $blockers[] = "{$pendingPayouts} payout(s) are still pending settlement";
                }

                return response()->json([
                    'message' => 'Your organizer profile cannot be deleted yet: '.implode('; ', $blockers).'.',
                    'blockers' => [
                        'active_events' => $activeEvents,
                        'pending_payouts' => $pendingPayouts,
                    ],
                ], 409);
            }

            // Anonymize public identity; keep the row (soft-deleted) so
            // historical events/orders/payouts keep their foreign keys.
            $locked->forceFill([
                'displayName' => 'Deleted organizer',
                'bio' => null,
                'avatarUrl' => null,
                'email' => null,
                'phone' => null,
                'website' => null,
                'socialLinks' => null,
                'isPublic' => false,
                'emailPublic' => false,
                'phonePublic' => false,
            ])->save();
            $locked->delete(); // SoftDeletes (deletedAt)

            OrganizerFollow::where('organizer_id', $locked->id)->delete();

            // Drop the organizer role; the account itself stays usable
            // as an attendee (account deletion is a separate flow).
            $organizerRoleIds = \App\Models\Role::whereIn('name', ['organizer', 'Organizer'])->pluck('id');
            if ($organizerRoleIds->isNotEmpty()) {
                $user->roles()->detach($organizerRoleIds);
            }
            $attrs = [];
            if (strtolower((string) $user->role) === 'organizer') $attrs['role'] = 'attendee';
            if ($organizerRoleIds->contains($user->role_id)) $attrs['role_id'] = null;
            if ($attrs) $user->forceFill($attrs)->save();
            // Revoke organizer credentials with the profile.
            \App\Models\ApiKey::where('organizer_id', $locked->id)->update(['revoked_at' => now()]);
            if (\Illuminate\Support\Facades\Schema::hasTable('webhooks')) {
                \Illuminate\Support\Facades\DB::table('webhooks')->where('organizer_id', $locked->id)->update(['status' => 'inactive']);
            }

            try {
                $this->auditLogService->log('organizer_profile_deleted', 'organizer', $locked->id, [
                    'active_events' => 0,
                    'pending_payouts' => 0,
                ], $user->id);
            } catch (\Throwable $e) {
            }

            return response()->json([
                'message' => 'Your organizer profile has been deleted. Your account remains active as an attendee, and records the platform must retain (such as completed transactions) are kept.',
                'data' => ['deleted' => true, 'organizerId' => $locked->id],
            ]);
        });
    }

    private function profileSettingsPayload(Organizer $organizer): array
    {
        $prefs = is_array($organizer->notificationPreferences) ? $organizer->notificationPreferences : [];

        return [
            'organizerId' => $organizer->id,
            'isPublic' => (bool) $organizer->isPublic,
            'emailPublic' => (bool) $organizer->emailPublic,
            'phonePublic' => (bool) $organizer->phonePublic,
            'hideSocialLinks' => (bool) $organizer->hideSocialLinks,
            'hideBrandingColors' => (bool) $organizer->hideBrandingColors,
            'notificationPreferences' => [
                // Default on when never set, matching the notifier.
                'ticketSales' => $prefs['ticketSales'] ?? true,
            ],
            'totalEventsCreated' => (int) $organizer->totalEventsCreated,
            'totalTicketsSold' => (int) $organizer->totalTicketsSold,
            // Step 192 settings stat cards.
            'memberSince' => $organizer->created_at?->toIso8601String(),
            'verificationStatus' => $organizer->verificationStatus,
        ];
    }

    /**
     * Resolve the caller's own organizer row or an error response:
     * 401 unauthenticated, 403 non-organizer, 404 organizer role but no
     * organizer profile row yet (setup incomplete).
     */
    private function resolveOwnOrganizer(Request $request): Organizer|\Illuminate\Http\JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $organizer = Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->first();
        if ($organizer) {
            return $organizer;
        }

        // hasRole() checks pivot/role_id only; the legacy role column is
        // still a source of truth elsewhere (isAdmin, frontend guards).
        $isOrganizer = in_array(strtolower((string) $user->role), ['organizer'], true)
            || $user->hasRole('organizer') || $user->hasRole('Organizer')
            || $user->roles()->whereIn('name', ['organizer', 'Organizer'])->exists();
        if (!$isOrganizer) {
            return response()->json(['message' => 'Forbidden — organizer role required'], 403);
        }

        return response()->json(['message' => 'Organizer profile not found'], 404);
    }

    /**
     * Legacy PUT /organizer/profile for backward compat — delegates to update
     */
    public function edit(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }
        $organizer = Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->firstOrFail();
        return response()->json([
            'data' => new OrganizerPrivateResource($organizer),
        ]);
    }

    /**
     * POST /api/organizers/me/upload-avatar — Auth, MIME, 5MB, S3, resize 400x400, delete old, audit, 10/min
     */
    public function uploadAvatar(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $isOrganizer = $user->hasRole('organizer') || $user->hasRole('Organizer') || Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->exists();
        if (!$isOrganizer) {
            $hasOrganizerRole = $user->roles()->whereIn('name', ['organizer', 'Organizer'])->exists();
            if (!$hasOrganizerRole) {
                return response()->json(['message' => 'Forbidden — organizer role required'], 403);
            }
        }

        // No profile -> 404 before file validation (spec order).
        $organizer = Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->first();
        if (!$organizer) {
            return response()->json(['message' => 'Organizer profile not found'], 404);
        }

        // Validate file — handle 413 for too large explicitly (before DB lock to fail fast)
        $validator = \Illuminate\Support\Facades\Validator::make($request->all(), [
            'avatar' => 'required|file|mimes:jpeg,png,webp|max:5120', // 5MB = 5120 KB
        ], [
            'avatar.max' => 'File too large. Maximum size is 5MB.',
            'avatar.mimes' => 'Invalid file type. Only jpeg, png, webp allowed.',
        ]);

        if ($validator->fails()) {
            $errors = $validator->errors();
            $isTooLarge = $errors->has('avatar') && str_contains(implode(' ', $errors->get('avatar')), 'too large');
            return response()->json([
                'message' => 'Validation failed',
                'errors' => $errors,
            ], $isTooLarge ? 413 : 422);
        }

        $file = $request->file('avatar');
        if (!$file || !$file->isValid()) {
            return response()->json(['message' => 'Invalid file upload', 'errors' => ['avatar' => ['Invalid file upload']]], 422);
        }

        // Check MIME explicitly (finfo)
        $mime = $file->getMimeType();
        $allowed = ['image/jpeg', 'image/png', 'image/webp'];
        if (!in_array($mime, $allowed, true)) {
            return response()->json(['message' => 'Invalid file type. Only jpeg, png, webp allowed.', 'errors' => ['avatar' => ['Invalid file type. Only jpeg, png, webp allowed.']]], 422);
        }

        if ($file->getSize() > 5 * 1024 * 1024) {
            return response()->json(['message' => 'File too large. Maximum size is 5MB.'], 413);
        }

        // Actual image content + pixel cap (decompression bomb),
        // matching the banner endpoint.
        $imageInfo = @getimagesize($file->getRealPath());
        if (!$imageInfo || !in_array($imageInfo[2], [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP], true)) {
            return response()->json(['message' => 'Invalid file type. Only jpeg, png, webp allowed.', 'errors' => ['avatar' => ['Invalid file type. Only jpeg, png, webp allowed.']]], 422);
        }
        if ($imageInfo[0] > 8000 || $imageInfo[1] > 8000 || ($imageInfo[0] * $imageInfo[1]) > 40000000) {
            return response()->json(['message' => 'Avatar dimensions are too large. Maximum 8000x8000 and 40 megapixels.', 'errors' => ['avatar' => ['Avatar dimensions are too large.']]], 422);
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

        try {
            // Extension from the verified MIME type only: the
            // client filename extension is attacker-controlled and
            // must never decide the stored path's suffix.
            $ext = match ($mime) {
                'image/png' => 'png',
                'image/webp' => 'webp',
                default => 'jpg',
            };
            $userId = $user->id;
            $timestamp = time();
            $unique = \Illuminate\Support\Str::random(6);
            $path = "avatars/{$userId}/{$timestamp}_{$unique}.{$ext}";

            // Resize/re-encode to 400x400 using GD. Fail closed:
            // the original bytes are NEVER stored, so an image GD
            // cannot decode/re-encode (e.g. a WebP polyglot with an
            // appended PHP payload) cannot reach public storage.
            $imageContent = file_get_contents($file->getRealPath());
            $resizedContent = $imageContent === false
                ? null
                : $this->resizeImageTo400($imageContent, $mime);
            if ($resizedContent === null || $resizedContent === '') {
                return response()->json(['message' => 'Invalid image. Avatar could not be processed.', 'errors' => ['avatar' => ['Invalid image.']]], 422);
            }

            // Choose disk: s3 if configured, else public (so tests don't need AWS)
            $disk = null;
            try {
                $disk = \App\Support\ObjectStorage::publicDisk();
            } catch (\Throwable $e) {
                $disk = Storage::disk('public');
            }

            $oldAvatarUrl = $organizer->avatarUrl;

            // Store resized image (outside DB tx — S3 cannot be rolled back)
            $disk->put($path, $resizedContent, 'public');

            // Generate URL — for s3, Storage::url will give S3 URL; for public, give /storage/...
            try {
                $avatarUrl = $disk->url($path);
            } catch (\Throwable $e) {
                $avatarUrl = $path;
            }

            // Update DB with row lock to prevent concurrent overwrites
            $oldAvatarUrl = \Illuminate\Support\Facades\DB::transaction(function () use ($organizer, $avatarUrl) {
                $locked = Organizer::where('id', $organizer->id)->lockForUpdate()->first();
                $previous = $locked?->avatarUrl;
                $locked?->update(['avatarUrl' => $avatarUrl]);

                return $previous;
            });

            // Delete old avatar if exists
            if ($oldAvatarUrl) {
                try {
                    // Try to extract path from URL
                    $oldPath = $this->extractStoragePath($oldAvatarUrl, $userId);
                    if ($oldPath && $oldPath !== $path) {
                        $disk->delete($oldPath);
                        // Also try s3 disk if we used public but old was s3
                        if ($disk->getConfig()['driver'] !== 's3') {
                            try { Storage::disk('s3')->delete($oldPath); } catch (\Throwable $e) {}
                        }
                    }
                } catch (\Throwable $e) {
                    // don't fail upload if delete fails
                }
            }

            // Audit
            try {
                $this->auditLogService->log('avatar_uploaded', 'organizer', $organizer->id, [
                    'avatarUrl' => $avatarUrl,
                    'oldAvatarUrl' => $oldAvatarUrl,
                ], $user->id);
            } catch (\Throwable $e) {}

            return response()->json(['avatarUrl' => $avatarUrl], 200);
        } catch (\Throwable $e) {
            \Log::error('avatar upload failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Failed to upload avatar'], 500);
        }
    }

    /**
     * Re-encode to a 400x400 image of the same format, or null.
     * Fail-closed: any decode/encode failure returns null and the
     * caller rejects the upload; original bytes (EXIF, appended
     * payloads, polyglots) are never returned as a fallback.
     */
    private function resizeImageTo400(string $content, string $mime): ?string
    {
        if (!extension_loaded('gd')) {
            return null;
        }
        // The stored extension comes from $mime, so the encoder for
        // that exact format must exist (no JPEG bytes in a .webp).
        if ($mime === 'image/webp' && !function_exists('imagewebp')) {
            return null;
        }
        $src = @imagecreatefromstring($content);
        if (!$src) {
            return null;
        }
        try {
            $width = imagesx($src);
            $height = imagesy($src);
            if ($width < 1 || $height < 1) {
                return null;
            }
            $dst = imagecreatetruecolor(400, 400);
            if (!$dst) {
                return null;
            }
            try {
                if (in_array($mime, ['image/png', 'image/webp'], true)) {
                    imagealphablending($dst, false);
                    imagesavealpha($dst, true);
                    $transparent = imagecolorallocatealpha($dst, 0, 0, 0, 127);
                    if ($transparent !== false) {
                        imagefill($dst, 0, 0, $transparent);
                    }
                }
                $size = min($width, $height);
                $srcX = (int) (($width - $size) / 2);
                $srcY = (int) (($height - $size) / 2);
                if (!imagecopyresampled($dst, $src, 0, 0, $srcX, $srcY, 400, 400, $size, $size)) {
                    return null;
                }
                ob_start();
                $encoded = match ($mime) {
                    'image/png' => imagepng($dst),
                    'image/webp' => imagewebp($dst),
                    'image/jpeg' => imagejpeg($dst, null, 90),
                    default => false,
                };
                $out = ob_get_clean();
                if (!$encoded || $out === false || $out === '') {
                    return null;
                }
                // Verify the encoder really produced the claimed
                // format before those bytes are stored under it.
                $check = @getimagesizefromstring($out);
                $expected = match ($mime) {
                    'image/png' => IMAGETYPE_PNG,
                    'image/webp' => IMAGETYPE_WEBP,
                    default => IMAGETYPE_JPEG,
                };
                return ($check && $check[2] === $expected) ? $out : null;
            } finally {
                imagedestroy($dst);
            }
        } catch (\Throwable $e) {
            return null;
        } finally {
            imagedestroy($src);
        }
    }

    private function extractStoragePath(?string $url, string $userId): ?string
    {
        if (!$url) return null;
        $path = str_starts_with($url, 'avatars/')
            ? $url
            : ltrim((string) parse_url($url, PHP_URL_PATH), '/');
        if (str_starts_with($path, 'storage/')) {
            $path = substr($path, strlen('storage/'));
        }
        $pos = strpos($path, 'avatars/');
        if ($pos !== false) {
            $path = substr($path, $pos);
        }
        // Pentest fix: avatarUrl is user-settable, so only ever delete
        // objects inside the caller's own avatar prefix. Anything else
        // (another organizer's avatar, ../ traversal to banners, ...)
        // is not ours to delete.
        $path = urldecode($path);
        if (!preg_match('#^avatars/'.preg_quote($userId, '#').'/[A-Za-z0-9._-]+$#', $path)
            || str_contains($path, '..')) {
            return null;
        }
        return $path;
    }

    public function auditLog(Request $request)
    {
        $user = $request->user() ?? auth()->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $organizer = Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->first();
        if (!$organizer) {
            return response()->json(['message' => 'Organizer profile not found'], 404);
        }

        // Check organizer role
        $isOrganizer = $user->hasRole('organizer') || $user->hasRole('Organizer') || Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->exists();
        if (!$isOrganizer) {
            $hasOrganizerRole = $user->roles()->whereIn('name', ['organizer', 'Organizer'])->exists();
            if (!$hasOrganizerRole && !Organizer::where('user_id', $user->id)->exists()) {
                return response()->json(['message' => 'Forbidden — organizer role required'], 403);
            }
        }

        $validated = $request->validate([
            'page' => ['sometimes', 'integer', 'min:1'],
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:100'],
            'action' => ['sometimes', 'string', 'max:100'],
        ]);

        $perPage = (int) ($validated['per_page'] ?? 15);
        $filters = [
            'target_type' => 'organizer',
            'target_id' => (string) $organizer->id,
            'per_page' => $perPage,
        ];
        if (!empty($validated['action'])) {
            $filters['action'] = $validated['action'];
        }

        try {
            $paginator = $this->auditLogService->filter($filters);
            // Ensure paginator respects page param
            $paginator->appends($request->only(['page', 'per_page', 'action']));

            return response()->json([
                'data' => $paginator->items(),
                'meta' => [
                    'current_page' => $paginator->currentPage(),
                    'last_page' => $paginator->lastPage(),
                    'per_page' => $paginator->perPage(),
                    'total' => $paginator->total(),
                ],
                'links' => [
                    'first' => $paginator->url(1),
                    'last' => $paginator->url($paginator->lastPage()),
                    'prev' => $paginator->previousPageUrl(),
                    'next' => $paginator->nextPageUrl(),
                ],
            ]);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::error('auditLog fetch failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Failed to fetch audit logs'], 500);
        }
    }
}
