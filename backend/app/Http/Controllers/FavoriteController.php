<?php

namespace App\Http\Controllers;

use App\Models\Event;
use App\Models\Favorite;
use Illuminate\Http\Request;

/**
 * Favorites/wishlist. Only published + public events can be
 * favorited or listed (draft/private/soft-deleted events are
 * invisible here), and the payload is minimized: no organizer
 * email/phone/commissionRate/verificationStatus/paymentDefault,
 * and only published, visible ticket tiers.
 *
 * Event ids are bigint: a non-numeric id (e.g. a UUID) is a 404,
 * never a Postgres type error (500). Route constraints enforce the
 * same for path parameters.
 */
class FavoriteController extends Controller
{
    public function index(Request $request)
    {
        $validated = $request->validate([
            'page' => ['sometimes', 'integer', 'min:1'],
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:100'],
        ]);
        $this->pruneOrphans($request->user()->id);

        $favorites = Favorite::where('user_id', $request->user()->id)
            ->whereHas('event', fn ($q) => $q->publiclyVisible())
            ->with([
                'event' => fn ($q) => $q->withoutEagerLoads()
                    ->select(['id', 'organizer_id', 'title', 'slug', 'description', 'start_datetime', 'end_datetime', 'timezone', 'venue_name', 'banner_image_url', 'status', 'category', 'deleted_at'])
                    ->with([
                        'organizer' => fn ($oq) => $oq->select(['id', 'displayName', 'avatarUrl', 'isPublic']),
                        'ticketTiers' => fn ($tq) => $tq
                            ->where('status', 'published')
                            ->where('is_visible', true)
                            ->select(['id', 'event_id', 'name', 'price', 'early_bird_price', 'early_bird_end_date', 'currency', 'status']),
                    ]),
            ])
            ->latest()
            ->paginate($validated['per_page'] ?? 20);

        return response()->json([
            'data' => $favorites->getCollection()->map(fn (Favorite $f) => $this->payload($f))->all(),
            'meta' => [
                'current_page' => $favorites->currentPage(),
                'last_page' => $favorites->lastPage(),
                'per_page' => $favorites->perPage(),
                'total' => $favorites->total(),
            ],
        ]);
    }

    /**
     * Full favorited event-id list for browse-page sync (the
     * paginated index caps at per_page, so >20 favorites would
     * otherwise render as un-favorited on browse).
     */
    public function ids(Request $request)
    {
        $this->pruneOrphans($request->user()->id);

        $ids = Favorite::where('user_id', $request->user()->id)
            ->whereHas('event', fn ($q) => $q->publiclyVisible())
            ->orderByDesc('created_at')
            ->pluck('event_id')
            ->map(fn ($id) => (int) $id)
            ->all();

        return response()->json(['data' => ['ids' => $ids]]);
    }

    /**
     * On-read cleanup: favorites whose event is gone (hard-deleted
     * or soft-deleted) are removed. Unpublished/private events are
     * only excluded from listings, not pruned — republishing the
     * event restores the favorite.
     */
    private function pruneOrphans(string $userId): void
    {
        Favorite::where('user_id', $userId)
            ->where(function ($q) {
                $q->whereDoesntHave('event')
                    ->orWhereHas('event', fn ($e) => $e->onlyTrashed());
            })
            ->delete();
    }

    public function store(Request $request)
    {
        $validated = $request->validate([
            'event_id' => ['required', 'integer'],
        ]);

        $event = Event::publiclyVisible()->find($validated['event_id']);
        if (! $event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        try {
            $favorite = Favorite::firstOrCreate([
                'user_id' => $request->user()->id,
                'event_id' => $event->id,
            ]);
        } catch (\Illuminate\Database\UniqueConstraintViolationException) {
            // Concurrent double-submit won the (user_id, event_id)
            // unique race: idempotent success with the winner's row,
            // never a 500 after the favorite was created.
            $favorite = Favorite::where('user_id', $request->user()->id)
                ->where('event_id', $event->id)->firstOrFail();
        }

        return response()->json([
            'data' => [
                'id' => $favorite->id,
                'event_id' => $favorite->event_id,
                'created_at' => $favorite->created_at?->toIso8601String(),
            ],
            'message' => 'Event added to favorites',
        ], 201);
    }

    public function destroy(Request $request, $eventId)
    {
        if (! ctype_digit((string) $eventId)) {
            return response()->json(['message' => 'Favorite not found'], 404);
        }

        $deleted = Favorite::where('user_id', $request->user()->id)
            ->where('event_id', (int) $eventId)
            ->delete();

        if (! $deleted) {
            return response()->json([
                'message' => 'Favorite not found',
            ], 404);
        }

        return response()->json([
            'message' => 'Event removed from favorites',
        ]);
    }

    public function check(Request $request, $eventId)
    {
        if (! ctype_digit((string) $eventId)) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        $isFavorite = Favorite::where('user_id', $request->user()->id)
            ->where('event_id', (int) $eventId)
            ->whereHas('event', fn ($q) => $q->publiclyVisible())
            ->exists();

        return response()->json([
            'data' => ['is_favorite' => $isFavorite],
        ]);
    }

    private function payload(Favorite $favorite): array
    {
        $event = $favorite->event;
        $organizer = $event?->organizer;

        return [
            'id' => $favorite->id,
            'event_id' => $favorite->event_id,
            'created_at' => $favorite->created_at?->toIso8601String(),
            'event' => $event ? [
                'id' => $event->id,
                'title' => $event->title,
                'slug' => $event->slug,
                'description' => $event->description,
                'start_datetime' => $event->start_datetime?->toIso8601String(),
                'end_datetime' => $event->end_datetime?->toIso8601String(),
                'timezone' => $event->timezone ?? null,
                'venue_name' => $event->venue_name,
                'banner_image_url' => $event->banner_image_url,
                'status' => $event->status,
                'category' => $event->category,
                'organizer' => ($organizer && $organizer->isPublic) ? [
                    'id' => $organizer->id,
                    'displayName' => $organizer->displayName,
                    'avatarUrl' => $organizer->avatarUrl,
                ] : null,
                'ticket_tiers' => $event->ticketTiers->map(fn ($t) => [
                    'id' => $t->id,
                    'name' => $t->name,
                    'price' => (float) $t->price,
                    // What checkout would charge now (pricing window /
                    // early bird), matching the event page "from" price.
                    'effective_price' => $t->getEffectivePrice(),
                    'currency' => $t->currency,
                ])->all(),
            ] : null,
        ];
    }
}
