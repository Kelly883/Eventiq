<?php

namespace App\Http\Controllers\Venue;

use App\Features\CheckIn\Policies\CheckInPolicy;
use App\Http\Controllers\Controller;
use App\Models\Event;
use App\Models\Role;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Venue = door staff only (no marketplace). Organizers assign
 * existing users by email to work check-in for one event; the
 * assignment grants the venue_staff role. Admins may assign for
 * any event. Staff see assigned events only — including private
 * and draft ones they are assigned to.
 */
class VenueStaffController extends Controller
{
    public function __construct(private CheckInPolicy $policy)
    {
    }

    // ------------------------------------------------------------ events

    public function events(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'page' => ['sometimes', 'integer', 'min:1'],
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:100'],
        ]);
        $user = $request->user();

        $scoped = $this->policy->scopeEvents(Event::query()->withoutEagerLoads(), $user);
        $summary = $this->summary(clone $scoped);

        $page = (clone $scoped)
            ->withCount([
                'tickets as tickets_sold_count' => fn ($q) => $q->whereIn('status', ['valid', 'checked_in']),
                'tickets as checked_in_count' => fn ($q) => $q->where(fn ($w) => $w->where('status', 'checked_in')->orWhere('checked_in', true)),
            ])
            ->orderBy('start_datetime')->orderBy('id')
            ->paginate($validated['per_page'] ?? 20);

        return response()->json([
            'data' => $page->getCollection()->map(fn (Event $e) => $this->eventPayload($user, $e))->all(),
            'meta' => [
                'current_page' => $page->currentPage(),
                'last_page' => $page->lastPage(),
                'per_page' => $page->perPage(),
                'total' => $page->total(),
            ],
            'summary' => $summary,
        ]);
    }

    public function event(Request $request, string $eventId): JsonResponse
    {
        $event = $this->findEvent($eventId);
        $user = $request->user();
        // Unassigned staff get 404: private/draft events they are not
        // assigned to must not leak existence.
        if (! $event || ! $this->policy->canAccessEvent($user, $event)) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        $event->loadCount([
            'tickets as tickets_sold_count' => fn ($q) => $q->whereIn('status', ['valid', 'checked_in']),
            'tickets as checked_in_count' => fn ($q) => $q->where(fn ($w) => $w->where('status', 'checked_in')->orWhere('checked_in', true)),
            'tickets as void_count' => fn ($q) => $q->whereIn('status', ['void', 'voided', 'cancelled', 'refunded']),
        ]);

        $tiers = $event->ticketTiers()->withoutEagerLoads()
            ->withCount([
                'tickets as expected_count' => fn ($q) => $q->whereIn('status', ['valid', 'checked_in']),
                'tickets as checked_in_count' => fn ($q) => $q->where(fn ($w) => $w->where('status', 'checked_in')->orWhere('checked_in', true)),
            ])
            ->orderBy('tier_order')->orderBy('id')->get();

        $payload = $this->eventPayload($user, $event);
        $payload['description'] = $event->description;
        $payload['venue_address'] = $event->venue_address;
        $payload['banner_image_url'] = $event->banner_image_url;
        $payload['capacity'] = $event->capacity;
        $payload['void_count'] = (int) ($event->void_count ?? 0);
        $payload['ticket_tiers'] = $tiers->map(fn ($t) => [
            'id' => $t->id,
            'name' => $t->name,
            'price' => (float) $t->price,
            'currency' => $t->currency,
            'status' => $t->status,
            'quantity' => $t->quantity !== null ? (int) $t->quantity : null,
            'expected' => (int) $t->expected_count,
            'checked_in' => (int) $t->checked_in_count,
        ])->all();

        return response()->json(['data' => $payload]);
    }

    // ------------------------------------------------------------- staff

    public function staff(Request $request, string $eventId): JsonResponse
    {
        $event = $this->manageableEvent($request->user(), $eventId);
        if ($event instanceof JsonResponse) {
            return $event;
        }

        $rows = DB::table('event_venue_staff')
            ->join('users', 'users.id', '=', 'event_venue_staff.user_id')
            ->where('event_venue_staff.event_id', $event->id)
            ->orderBy('event_venue_staff.created_at')->orderBy('users.name')
            ->get([
                'event_venue_staff.id as assignment_id',
                'event_venue_staff.created_at as assigned_at',
                'users.id as user_id', 'users.name', 'users.email',
            ]);

        return response()->json([
            'data' => $rows->map(fn ($r) => $this->assignmentPayload($event->id, $r))->all(),
        ]);
    }

    public function assign(Request $request, string $eventId): JsonResponse
    {
        $event = $this->manageableEvent($request->user(), $eventId);
        if ($event instanceof JsonResponse) {
            return $event;
        }

        $validated = $request->validate(['email' => ['required', 'email', 'max:255']]);
        $email = strtolower(trim($validated['email']));

        $staff = User::whereRaw('LOWER(email) = ?', [$email])->first();

        // Anti-enumeration: existent, nonexistent, suspended,
        // deleted and admin/superadmin targets all get the exact
        // same generic response with no id/name — this endpoint
        // must not be an account-existence oracle for organizers.
        // Only an eligible account is actually assigned; the
        // organizer sees real assignments via the staff list.
        $eligible = $staff
            && (($staff->status ?? 'active') === 'active')
            && empty($staff->anonymized_at)
            && ! $staff->isAdmin();

        if ($eligible) {
            // Autocommit statements (Neon pooler 25P02 class).
            // Compensation: if the role grant fails after THIS
            // request inserted the assignment, remove the
            // assignment again so a failed assign leaves no
            // half-applied state. A pre-existing assignment is
            // kept — retrying assign re-runs the idempotent
            // grant and self-heals the role.
            $inserted = DB::table('event_venue_staff')->insertOrIgnore([
                'event_id' => $event->id,
                'user_id' => $staff->id,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            try {
                $this->grantVenueStaffRole($staff);
            } catch (\Throwable $e) {
                if ($inserted > 0) {
                    try {
                        DB::table('event_venue_staff')
                            ->where('event_id', $event->id)
                            ->where('user_id', $staff->id)->delete();
                    } catch (\Throwable) {
                        // Original error surfaces; assignment row
                        // alone still scopes door access correctly
                        // and a retry heals the role.
                    }
                }
                throw $e;
            }
        }

        return response()->json([
            'message' => 'If an account exists for this email and is eligible, it has been assigned as door staff for this event.',
        ], 202);
    }

    public function unassign(Request $request, string $eventId, string $userId): JsonResponse
    {
        $event = $this->manageableEvent($request->user(), $eventId);
        if ($event instanceof JsonResponse) {
            return $event;
        }

        // Snapshot the assignment so a failure in the role-drop
        // sequence below can restore it: without compensation a
        // retry would 404 (assignment gone) while the
        // venue_staff role silently remained.
        $assignment = DB::table('event_venue_staff')
            ->where('event_id', $event->id)->where('user_id', $userId)->first();
        if (! $assignment) {
            return response()->json(['message' => 'Staff assignment not found.'], 404);
        }
        $deleted = DB::table('event_venue_staff')
            ->where('event_id', $event->id)->where('user_id', $userId)->delete();
        if (! $deleted) {
            return response()->json(['message' => 'Staff assignment not found.'], 404);
        }

        try {
            $this->dropVenueStaffRoleIfOrphaned($userId);
        } catch (\Throwable $e) {
            try {
                DB::table('event_venue_staff')->insertOrIgnore([
                    'event_id' => $event->id,
                    'user_id' => $userId,
                    'created_at' => $assignment->created_at ?? now(),
                    'updated_at' => $assignment->updated_at ?? now(),
                ]);
            } catch (\Throwable) {
            }
            throw $e;
        }

        return response()->json(['message' => 'Staff member removed from this event.']);
    }

    private function dropVenueStaffRoleIfOrphaned(string $userId): void
    {
        // Drop the venue_staff role once no assignments remain —
        // unless the user is an organizer/admin (their door access
        // comes from that role, and removing venue_staff must not
        // disturb a primary role they rely on).
        $staff = User::find($userId);
        $legacyPrivileged = in_array($staff?->role, ['organizer', 'admin', 'superadmin', 'super_admin', 'super-admin'], true);
        if ($staff
            && ! DB::table('event_venue_staff')->where('user_id', $userId)->exists()
            && ! $legacyPrivileged
            && ! $staff->hasRole('organizer') && ! $staff->hasRole('admin')) {
            $role = Role::where('name', 'venue_staff')->first();
            if ($role) {
                $staff->roles()->detach($role->id);
                if ((string) $staff->role_id === (string) $role->id) {
                    // Never overwrite a privileged legacy role.
                    $fill = ['role_id' => null];
                    if (in_array($staff->role, [null, '', 'venue_staff'], true)) {
                        $fill['role'] = 'attendee';
                    }
                    $staff->forceFill($fill)->save();
                }
            }
        }
    }

    // ----------------------------------------------------------- helpers

    private function findEvent(string $eventId): ?Event
    {
        if (! ctype_digit($eventId)) {
            return null;
        }

        return Event::withoutEagerLoads()->find((int) $eventId);
    }

    /** Organizer-own or admin; 404 unknown, 403 known-but-not-yours. */
    private function manageableEvent(User $user, string $eventId): Event|JsonResponse
    {
        $event = $this->findEvent($eventId);
        if (! $event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }
        if (! $this->policy->isAdmin($user) && ! $this->policy->ownsEvent($user, $event)) {
            return response()->json(['message' => 'Only the event organizer or an admin can manage door staff.'], 403);
        }

        return $event;
    }

    private function grantVenueStaffRole(User $staff): void
    {
        // roles is migration-guaranteed: no Schema::hasTable
        // probe in the assign submit path.
        $role = Role::ensureByName('venue_staff', 'Venue door staff (check-in for assigned events)');
        $hadPivot = $staff->roles()->whereKey($role->id)->exists();
        $previousPrimary = ['role_id' => $staff->role_id, 'role' => $staff->role];
        try {
            if (! $hadPivot) {
                $staff->roles()->attach($role->id);
            }
            // Only promote the primary role when there is none worth
            // keeping: an organizer/admin legacy role (role_id may be
            // empty on legacy rows) must never be overwritten with
            // venue_staff — that was a silent demotion.
            if (empty($staff->role_id)
                && in_array($staff->role, [null, '', 'attendee', 'venue_staff'], true)) {
                $staff->forceFill(['role_id' => $role->id, 'role' => 'venue_staff'])->save();
            }
        } catch (\Throwable $e) {
            // Compensate only what this call added, so a failed
            // grant does not leave a venue_staff role behind
            // with no assignment (assign() removes its row too).
            try {
                if (! $hadPivot) {
                    $staff->roles()->detach($role->id);
                }
                $staff->forceFill($previousPrimary)->save();
            } catch (\Throwable) {
            }
            throw $e;
        }
    }

    private function assignmentPayload(int $eventId, object $row): array
    {
        return [
            'id' => $row->assignment_id ?? ($eventId . ':' . $row->user_id),
            'user' => ['id' => $row->user_id, 'name' => $row->name, 'email' => $row->email],
            'event_id' => $eventId,
            'role' => 'venue_staff',
            'created_at' => $row->assigned_at
                ? \Illuminate\Support\Carbon::parse($row->assigned_at)->toIso8601String()
                : null,
        ];
    }

    private function eventPayload(User $user, Event $event): array
    {
        return [
            'id' => $event->id,
            'title' => $event->title,
            'slug' => $event->slug,
            'starts_at' => $event->start_datetime?->toIso8601String(),
            'ends_at' => $event->end_datetime?->toIso8601String(),
            'start_datetime' => $event->start_datetime?->toIso8601String(),
            'end_datetime' => $event->end_datetime?->toIso8601String(),
            'venue_name' => $event->venue_name,
            'status' => $event->status,
            'visibility' => $event->is_public ? 'public' : 'private',
            'is_public' => (bool) $event->is_public,
            'tickets_sold' => (int) ($event->tickets_sold_count ?? 0),
            'expected' => (int) ($event->tickets_sold_count ?? 0),
            'checked_in' => (int) ($event->checked_in_count ?? 0),
            'access' => $this->policy->accessLevel($user, $event),
        ];
    }

    private function summary($scoped): array
    {
        $today = now()->startOfDay();
        $tomorrow = $today->copy()->addDay();
        $ids = (clone $scoped)->pluck('events.id');

        $ticketCounts = DB::table('tickets')
            ->whereIn('event_id', $ids)
            ->selectRaw("SUM(CASE WHEN status IN ('valid','checked_in') THEN 1 ELSE 0 END) as expected")
            ->selectRaw("SUM(CASE WHEN status = 'checked_in' OR checked_in THEN 1 ELSE 0 END) as checked_in")
            ->first();

        return [
            'total_events' => (clone $scoped)->count(),
            'upcoming_events' => (clone $scoped)->where('start_datetime', '>=', now())->count(),
            'today_events' => (clone $scoped)
                ->where('start_datetime', '<', $tomorrow)
                ->where('end_datetime', '>=', $today)->count(),
            'total_checked_in' => (int) ($ticketCounts->checked_in ?? 0),
            'total_expected' => (int) ($ticketCounts->expected ?? 0),
        ];
    }
}
