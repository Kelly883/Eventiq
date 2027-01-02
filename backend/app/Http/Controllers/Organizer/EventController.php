<?php

namespace App\Http\Controllers\Organizer;

use App\Features\EmailNotifications\Services\HtmlSanitizer;
use App\Features\Ticketing\Services\TicketTierService;
use App\Http\Controllers\Controller;
use App\Http\Requests\StoreEventRequest;
use App\Http\Requests\UpdateEventRequest;
use App\Http\Resources\EventResource;
use App\Jobs\DecrementTotalEventsCreated;
use App\Jobs\IncrementTotalEventsCreated;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Services\Audit\AuditLogger;
use App\Services\VirusScanning\ScanResult;
use App\Services\VirusScanning\VirusScanner;
use Illuminate\Database\QueryException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\Response;

class EventController extends Controller
{
    public function __construct(private TicketTierService $tierService) {}
    /**
     * GET /api/organizer/events — List organizer's events
     *
     * Paginated (15/page default, max 100), includes ticketTiers and a
     * tickets_sold aggregate (sum of tier sold_count, one subquery — no N+1).
     *
     * ?status= accepts the organizer list tabs plus legacy raw statuses:
     *  - upcoming:  published and not ended yet (includes currently-live
     *               events: end_datetime >= now, or no end and start >= now)
     *  - past:      archived/cancelled (terminal, any date), or
     *               published/flagged whose end (or start, if no end) passed
     *  - draft:     raw status draft
     *  - published: raw status published (legacy compat, any date)
     * ?search= matches title (case-insensitive substring), organizer-scoped.
     */
    public function index(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $organizer = $this->resolveOrganizer($user);
        if (!$organizer) {
            return response()->json(['message' => 'Forbidden — organizer profile required'], 403);
        }

        Gate::forUser($user)->authorize('viewAny', Event::class);

        $validated = $request->validate([
            'status' => ['nullable', 'string', 'in:upcoming,past,draft,published,pending_review'],
            'search' => ['nullable', 'string', 'max:255'],
            'page' => ['nullable', 'integer', 'min:1', 'max:100000'],
            'per_page' => ['nullable', 'integer', 'min:1'], // clamped to 100 below (existing contract)
        ]);

        $status = $validated['status'] ?? null;
        $now = now();

        $query = Event::without('analyticsEventsMetric')
            ->with(['ticketTiers:id,event_id,name,price,quantity,sold_count,sales_start_date,sales_end_date,tier_order,is_active,currency,status', 'organizer:id,displayName,user_id'])
            ->withSum('ticketTiers as tickets_sold', 'sold_count')
            ->where('organizer_id', $organizer->id);

        match ($status) {
            'upcoming' => $query->where('status', 'published')
                ->where(function ($q) use ($now) {
                    $q->where('end_datetime', '>=', $now)
                        ->orWhere(function ($q2) use ($now) {
                            $q2->whereNull('end_datetime')->where('start_datetime', '>=', $now);
                        });
                })
                ->orderBy('start_datetime'),
            'past' => $query->where(function ($q) use ($now) {
                    $q->whereIn('status', ['archived', 'cancelled'])
                        ->orWhere(function ($q2) use ($now) {
                            $q2->whereIn('status', ['published', 'flagged'])
                                ->where(function ($q3) use ($now) {
                                    $q3->where('end_datetime', '<', $now)
                                        ->orWhere(function ($q4) use ($now) {
                                            $q4->whereNull('end_datetime')->where('start_datetime', '<', $now);
                                        });
                                });
                        });
                })
                ->orderByDesc('start_datetime'),
            'draft', 'published', 'pending_review' => $query->where('status', $status)->orderByDesc('created_at'),
            default => $query->orderByDesc('created_at'),
        };

        $search = trim((string) ($validated['search'] ?? ''));
        if ($search !== '') {
            // Escape LIKE wildcards so %/_ in the query match literally.
            // LikeSearch ESCAPE '!' — ESCAPE '\\' breaks PDO-pgsql.
            $query->whereRaw('LOWER(title) LIKE ? ESCAPE \'!\'', [\App\Support\LikeSearch::pattern(strtolower($search))]);
        }

        $perPage = max(1, min(100, (int) ($validated['per_page'] ?? 15)));

        $paginator = $query->paginate($perPage);

        // Transform via resource but keep pagination meta
        return EventResource::collection($paginator)->response();
    }

    /**
     * POST /api/organizer/events — Create event with ticket tiers
     */
    public function store(StoreEventRequest $request)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $organizer = $this->resolveOrganizer($user);
        if (!$organizer) {
            return response()->json(['message' => 'Forbidden — organizer profile required'], 403);
        }

        Gate::forUser($user)->authorize('create', Event::class);

        $validated = $request->validated();

        // Idempotency: if Idempotency-Key header provided, return cached response for duplicate
        $idempotencyKey = $request->header('Idempotency-Key');
        $idempotencyCacheKey = null;
        $idempotencyLock = null;
        if ($idempotencyKey) {
            $idempotencyCacheKey = 'event:store:' . $user->id . ':' . sha1($idempotencyKey);
            if ($cached = \Illuminate\Support\Facades\Cache::get($idempotencyCacheKey)) {
                return response()->json($cached, 201);
            }
            // Serialize concurrent duplicates: the loser waits, then
            // re-checks the cache instead of creating a second event.
            $idempotencyLock = \Illuminate\Support\Facades\Cache::lock($idempotencyCacheKey . ':lock', 30);
            if (! $idempotencyLock->block(10)) {
                return response()->json(['message' => 'Duplicate request in progress. Please retry.'], 409);
            }
            if ($cached = \Illuminate\Support\Facades\Cache::get($idempotencyCacheKey)) {
                $idempotencyLock->release();
                return response()->json($cached, 201);
            }
        }

        // Reads BEFORE the transaction (prod 2026-12-28: create
        // 500ed 25P02 on requiresFirstPublishReview's exists()
        // inside the transaction — same poisoned-connection class
        // as become-organizer). The transaction below is
        // write-only and short: no schema/relation reads, no
        // slug existence loop inside it.
        $eventData = $this->mapEventData($validated, $organizer->id);
        $eventData['user_id'] = $organizer->user_id ?? $organizer->userId ?? null;
        // Tier 0 gate: an unverified organizer's first publish
        // goes to pending_review for admin approval instead of
        // straight to published. The response carries the
        // pending_review status so the organizer sees it.
        if (($eventData['status'] ?? null) === 'published'
            && app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class)
                ->requiresFirstPublishReview($organizer)) {
            $eventData['status'] = 'pending_review';
        }
        // Generate unique slug from title.
        // A random 6-char suffix makes collisions astronomically unlikely even under
        // concurrent identical-title creates, so the while(exists) loop is a safety
        // net rather than the primary uniqueness mechanism.
        if (!isset($eventData['slug']) && isset($eventData['title'])) {
            $baseSlug = Str::slug($eventData['title']);
            // Try base slug first (clean URLs for unique titles), then add random suffix
            $slug = $baseSlug;
            // withTrashed: the unique slug index covers soft-deleted
            // rows too, so an exists() that excludes them can pick a
            // slug the insert then rejects (23505).
            if (Event::withTrashed()->where('slug', $slug)->exists()) {
                $suffix = Str::random(6);
                $slug = $baseSlug . '-' . $suffix;
                // Safety net: if by some chance the random suffix collides, append counter
                $attempt = 1;
                while (Event::withTrashed()->where('slug', $slug)->exists() && $attempt < 50) {
                    $slug = $baseSlug . '-' . $suffix . '-' . $attempt++;
                }
            }
            $eventData['slug'] = $slug;
        }

        try {
            // Essential writes only (event + tiers); every
            // non-essential write in the path is savepoint
            // best-effort (observer bookkeeping, audit) or
            // after-commit guarded (webhooks). Retry on unique
            // violations (slug race / sequence lag): each failed
            // insert advances the sequence, and a fresh slug
            // suffix clears slug collisions.
            // Clear any inherited aborted/open transaction state
            // immediately before the essential writes, whatever
            // upstream middleware did.
            \App\Support\AbortedConnectionGuard::clear('POST /api/organizer/events store', (string) $user->id);
            $event = null;
            for ($attempt = 1; $attempt <= 3; $attempt++) {
                try {
                    // Query trail for primary identification: if a
                    // statement fails (or a swallowed upstream
                    // failure already aborted the transaction),
                    // the log names the failing step, SQLSTATE,
                    // SQL and the preceding statements (SQL only,
                    // no bindings).
                    DB::flushQueryLog();
                    DB::enableQueryLog();
                    try {
                        // AUTOCOMMIT essential inserts, no enclosing
                        // transaction (prod 2026-12-28 12:36 UTC
                        // query_trail: events insert returned id
                        // 10/11/12, ticket_tiers insert then 25P02
                        // every attempt, nothing between them).
                        // Whatever server-side object aborted that
                        // transaction (trigger/deferred constraint/
                        // RLS divergence — migration 000003 repairs
                        // it) cannot poison a later statement here:
                        // each insert commits alone, a failure
                        // surfaces its REAL sqlstate, and partial
                        // rows are removed by compensating cleanup.
                        $event = $this->insertEventWithTiers($validated, $eventData, $organizer);
                    } catch (QueryException $e) {
                        Log::error('event_store.query_trail', [
                            'attempt' => $attempt,
                            'sqlstate' => (string) ($e->errorInfo[0] ?? $e->getCode()),
                            'failing_sql' => $e->getSql(),
                            'error' => $e->getMessage(),
                            'preceding_queries' => array_slice(array_column(
                                DB::getQueryLog(), 'query'
                            ), -12),
                        ]);
                        throw $e;
                    } finally {
                        DB::disableQueryLog();
                        DB::flushQueryLog();
                    }
                    break;
                } catch (QueryException $e) {
                    $sqlstate = (string) ($e->errorInfo[0] ?? $e->getCode());
                    $isUniqueViolation = $sqlstate === '23505'
                        || str_contains($e->getMessage(), 'UNIQUE constraint failed');
                    // Aborted/concurrency/connection states: the
                    // transaction was already aborted before the
                    // observer savepoints could establish (prod
                    // 2026-12-28: analytics+calendar 25P02, tiers
                    // insert 25P02) or a concurrency error skipped
                    // savepoint rollback. No savepoint can recover
                    // that; roll back, reconnect, retry the whole
                    // essential write — nothing committed yet.
                    $isAbortedState = in_array($sqlstate, [
                        '25P02', '40001', '40P01', '57P01', '08006', '08003',
                    ], true) || str_contains($e->getMessage(), 'deadlock detected');
                    if ((! $isUniqueViolation && ! $isAbortedState) || $attempt === 3) {
                        throw $e;
                    }
                    Log::warning('Event store transaction failed, retrying', [
                        'attempt' => $attempt,
                        'sqlstate' => $sqlstate,
                        'error' => $e->getMessage(),
                        'sql' => $e->getSql(),
                    ]);
                    if ($isUniqueViolation && isset($eventData['slug'])) {
                        $eventData['slug'] .= '-' . Str::random(6);
                    }
                    if ($isAbortedState) {
                        try {
                            while (DB::transactionLevel() > 0) {
                                DB::rollBack();
                            }
                        } catch (\Throwable) {
                        }
                        try {
                            DB::connection()->getPdo()->exec('ROLLBACK');
                        } catch (\Throwable) {
                        }
                        DB::reconnect();
                        \App\Support\AbortedConnectionGuard::clear(
                            'POST /api/organizer/events store retry',
                            (string) $user->id,
                        );
                    }
                }
            }

            // After commit, autocommit, each step isolated: a
            // diverged analytics/calendar/cache/audit/webhook
            // schema logs and is skipped, never fails publish.
            $this->runPublishBookkeeping($event, $user, $request, $organizer);

            $response = (new EventResource($event))->response()->setStatusCode(201);
            // Store idempotency cache for 24h
            if ($idempotencyCacheKey) {
                try {
                    \Illuminate\Support\Facades\Cache::put($idempotencyCacheKey, $response->getData(true), 86400);
                } catch (\Throwable $e) {}
            }
            $idempotencyLock?->release();
            // PRD step 139: queued counter update (recount job,
            // unique per organizer). Idempotent replays returned
            // above, so this fires once per created event.
            try {
                IncrementTotalEventsCreated::dispatch($organizer->id);
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Failed to dispatch IncrementTotalEventsCreated', ['error' => $e->getMessage()]);
            }
            return $response;
        } catch (\Throwable $e) {
            $idempotencyLock?->release();
            \Illuminate\Support\Facades\Log::error('Event store failed', ['error' => $e->getMessage(), 'trace' => $e->getTraceAsString()]);
            AuditLogger::forEvent(
                action: 'event.create_failed',
                user: $user,
                eventId: null,
                request: $request,
                description: 'Failed to create event: ' . $e->getMessage()
            );
            $debug = app()->hasDebugModeEnabled();
            return response()->json([
                'message' => 'Failed to create event',
                'error' => $debug ? $e->getMessage() : 'An internal error occurred.',
            ], 500);
        }
    }

    /**
     * Essential publish writes in AUTOCOMMIT: event insert, then
     * tier inserts, each committing on its own. On any failure,
     * compensating cleanup deletes the partial tiers/event so no
     * orphan is left, then the original exception (real SQLSTATE,
     * never a masked 25P02 from an enclosing transaction) is
     * rethrown for the caller's retry logic. When a caller
     * transaction does exist (tests), each insert is savepoint-
     * wrapped so a failure can roll back to it and cleanup can
     * still run inside that transaction.
     */
    private function insertEventWithTiers(array $validated, array $eventData, Organizer $organizer): Event
    {
        $now = now();
        $eventRow = array_merge($eventData, [
            'version' => $eventData['version'] ?? 1,
            'created_at' => $now,
            'updated_at' => $now,
        ]);
        $eventId = null;
        $tierIds = [];
        try {
            try {
                $eventId = $this->essentialInsert(
                    fn () => DB::table('events')->insertGetId($eventRow)
                );
            } catch (QueryException $e) {
                Log::error('event_store.essential_write_failed', [
                    'step' => 'event_insert',
                    'sqlstate' => (string) ($e->errorInfo[0] ?? $e->getCode()),
                    'sql' => $e->getSql(),
                    'error' => $e->getMessage(),
                ]);
                throw $e;
            }
            $event = new Event();
            $event->forceFill(array_merge($eventRow, ['id' => $eventId]));
            $event->exists = true;
            $event->wasRecentlyCreated = true;

            $tierColumns = ['event_id', 'name', 'description', 'price',
                'early_bird_price', 'early_bird_end_date', 'is_active',
                'quantity', 'sales_start_date', 'sales_end_date',
                'benefits_description', 'tier_image_url',
                'max_per_customer', 'tier_order', 'status', 'currency'];
            $createdTiers = collect();
            foreach ($validated['ticket_tiers'] ?? [] as $index => $tierData) {
                $tierRow = array_intersect_key(
                    $this->mapTierData($tierData, $eventId, $index),
                    array_flip($tierColumns),
                );
                $tierRow['created_at'] = $now;
                $tierRow['updated_at'] = $now;
                try {
                    $tierId = $this->essentialInsert(
                        fn () => DB::table('ticket_tiers')->insertGetId($tierRow)
                    );
                } catch (QueryException $e) {
                    Log::error('event_store.essential_write_failed', [
                        'step' => 'ticket_tier_insert_' . $index,
                        'event_id' => $eventId,
                        'sqlstate' => (string) ($e->errorInfo[0] ?? $e->getCode()),
                        'sql' => $e->getSql(),
                        'error' => $e->getMessage(),
                    ]);
                    throw $e;
                }
                $tierIds[] = $tierId;
                $tier = new TicketTier();
                $tier->forceFill(array_merge($tierRow, ['id' => $tierId]));
                $tier->exists = true;
                $tier->wasRecentlyCreated = true;
                $createdTiers->push($tier);
            }
            $event->setRelation('ticketTiers', $createdTiers);
            $event->setRelation('organizer', $organizer);

            return $event;
        } catch (\Throwable $e) {
            $this->cleanupPartialPublish($eventId, $tierIds);
            throw $e;
        }
    }

    private function essentialInsert(callable $insert): mixed
    {
        if (DB::transactionLevel() === 0
            || ! in_array(DB::getDriverName(), ['pgsql', 'sqlite'], true)) {
            return $insert();
        }
        $name = 'essential_' . bin2hex(random_bytes(6));
        DB::statement("SAVEPOINT {$name}");
        try {
            $result = $insert();
            DB::statement("RELEASE SAVEPOINT {$name}");

            return $result;
        } catch (\Throwable $e) {
            try {
                DB::statement("ROLLBACK TO SAVEPOINT {$name}");
                DB::statement("RELEASE SAVEPOINT {$name}");
            } catch (\Throwable) {
            }
            throw $e;
        }
    }

    private function cleanupPartialPublish(?int $eventId, array $tierIds): void
    {
        if ($eventId === null && $tierIds === []) {
            return;
        }
        try {
            \App\Support\AbortedConnectionGuard::clear('event store partial cleanup');
            if ($tierIds !== []) {
                DB::table('ticket_tiers')->whereIn('id', $tierIds)->delete();
            }
            if ($eventId !== null) {
                DB::table('ticket_tiers')->where('event_id', $eventId)->delete();
                DB::table('events')->where('id', $eventId)->delete();
            }
        } catch (\Throwable $cleanupError) {
            Log::error('event_store.partial_cleanup_failed', [
                'event_id' => $eventId,
                'tier_ids' => $tierIds,
                'error' => $cleanupError->getMessage(),
            ]);
        }
    }

    /**
     * Non-essential publish bookkeeping, run AFTER the essential
     * transaction commits, in autocommit, each step isolated.
     */
    private function runPublishBookkeeping(Event $event, $user, Request $request, Organizer $organizer): void
    {
        $steps = [
            'observer_bookkeeping' => fn () => (new \App\Observers\EventObserver())->createdNow($event),
            'audit' => fn () => AuditLogger::forEvent(
                action: 'event.created',
                user: $user,
                eventId: (string) $event->id,
                newValues: $event->attributesToArray(),
                request: $request,
                description: "Event '{$event->title}' created with "
                    . $event->ticketTiers->count() . ' ticket tiers',
            ),
            'webhook' => fn () => app(\App\Features\ApiKeys\Services\WebhookDispatcher::class)
                ->dispatch('event.created', (int) $organizer->id, [
                    'event_id' => $event->id,
                    'organizer_id' => $event->organizer_id,
                    'title' => $event->title,
                    'status' => $event->status,
                    'start_datetime' => optional($event->start_datetime)->toIso8601String(),
                ]),
        ];
        foreach ($steps as $step => $fn) {
            try {
                $fn();
            } catch (\Throwable $e) {
                Log::warning('event_store.bookkeeping_failed', [
                    'step' => $step,
                    'event_id' => $event->id,
                    'sqlstate' => $e instanceof QueryException
                        ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                    'sql' => $e instanceof QueryException ? $e->getSql() : null,
                    'error' => $e->getMessage(),
                ]);
                // A failed autocommit statement can leave a pooled
                // connection aborted; clear before the next step.
                try {
                    \App\Support\AbortedConnectionGuard::clear(
                        'event_store bookkeeping ' . $step, (string) $user->id,
                    );
                } catch (\Throwable) {
                }
            }
        }
    }

    /**
     * GET /api/organizer/events/:eventId — Get single event with tiers
     */
    public function show(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            AuditLogger::forEvent(
                action: 'event.show_attempt',
                user: $user,
                eventId: (string) $eventId,
                request: $request,
                description: 'Unauthenticated attempt to view event'
            );
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::without('analyticsEventsMetric')->with(['ticketTiers', 'organizer'])->find($eventId) : null;

        if (!$event) {
            AuditLogger::forEvent(
                action: 'event.show_not_found',
                user: $user,
                eventId: (string) $eventId,
                request: $request,
                description: 'Attempted to view non-existent event'
            );
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('view', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            AuditLogger::forEvent(
                action: 'event.show_unauthorized',
                user: $user,
                eventId: (string) $event->id,
                request: $request,
                description: 'Unauthorized attempt to view event'
            );
            return response()->json(['message' => 'Forbidden — you do not own this event'], 403);
        }

        AuditLogger::forEvent(
            action: 'event.viewed',
            user: $user,
            eventId: (string) $event->id,
            request: $request,
            description: "Event '{$event->title}' viewed"
        );

        return new EventResource($event);
    }

    /**
     * PATCH /api/organizer/events/:eventId — Update event and tiers
     * Handles create / update / delete of tiers in one transaction
     */
    public function update(UpdateEventRequest $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::without('analyticsEventsMetric')->with('ticketTiers')->find($eventId) : null;

        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('update', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you do not own this event'], 403);
        }

        $validated = $request->validated();

        $maxRetries = 5;
        $retryDelay = 0.1; // 100ms

        for ($attempt = 0; $attempt < $maxRetries; $attempt++) {
            try {
                // Autocommit essential path: explicit transaction +
                // row lock is aborted server-side by Neon pooler
                // (25P02, publish/checkout saga). Snapshot for
                // compensation if tier sync fails after event update.
                // Audit #103: record only the fields THIS request
                // writes (before + set values from the fresh row);
                // compensation restores a field only while it still
                // holds our value, so a concurrent admin flag/cancel
                // or edit is never overwritten by a stale whole-row
                // snapshot.
                $eventWrites = [];
                try {
                    $lockedEvent = Event::where('id', $event->id)->firstOrFail();
                    // Invariants against effective (merged) values, so
                    // patching only one side cannot invert dates or
                    // shrink capacity below tickets already sold.
                    $effectiveStart = $validated['start_datetime'] ?? $lockedEvent->start_datetime;
                    $effectiveEnd = $validated['end_datetime'] ?? $lockedEvent->end_datetime;
                    if ($effectiveStart && $effectiveEnd
                        && \Carbon\Carbon::parse($effectiveEnd)->lte(\Carbon\Carbon::parse($effectiveStart))) {
                        throw ValidationException::withMessages([
                            'end_datetime' => ['End date must be after start date.'],
                        ]);
                    }
                    if (array_key_exists('capacity', $validated)) {
                        $sold = (int) TicketTier::where('event_id', $lockedEvent->id)->sum('sold_count');
                        if ((int) $validated['capacity'] < $sold) {
                            throw ValidationException::withMessages([
                                'capacity' => ["Capacity cannot be less than {$sold} tickets already sold."],
                            ]);
                        }
                    }
                    // Update event fields if present
                    $eventData = $this->mapEventData($validated, $lockedEvent->organizer_id, true);
                    // Moderation guard: organizer may only move between
                    // draft/published/pending_review; flagged/cancelled/
                    // archived are admin-controlled and cannot be undone here.
                    if (isset($eventData['status']) && $eventData['status'] !== $lockedEvent->status
                        && ! in_array($lockedEvent->status, ['draft','published','pending_review'], true)) {
                        throw ValidationException::withMessages([
                            'status' => ['This event status can only be changed by an administrator.'],
                        ]);
                    }
                    // Tier 0 gate (same rule as store): publishing a
                    // not-yet-published event as an unverified organizer
                    // without an approved first publish lands in
                    // pending_review. Editing an already-published
                    // event is unaffected; withdrawing to draft is
                    // always allowed.
                    if (($eventData['status'] ?? null) === 'published'
                        && $lockedEvent->status !== 'published') {
                        $eventOrganizer = Organizer::find($lockedEvent->organizer_id);
                        if ($eventOrganizer
                            && app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class)
                                ->requiresFirstPublishReview($eventOrganizer)) {
                            $eventData['status'] = 'pending_review';
                        }
                    }
                    if (!empty($eventData)) {
                        $beforeAttrs = $lockedEvent->getAttributes();
                        $lockedEvent->update($eventData);
                        $afterAttrs = $lockedEvent->getAttributes();
                        foreach (array_keys($eventData) as $field) {
                            $eventWrites[$field] = [
                                'before' => $beforeAttrs[$field] ?? null,
                                'set' => $afterAttrs[$field] ?? null,
                            ];
                        }
                    }

                    // Handle ticket tiers if provided
                    if (array_key_exists('ticket_tiers', $validated)) {
                        $incomingTiers = $validated['ticket_tiers'] ?? [];
                        $updatedTiers = $this->tierService->syncTiers(
                            $lockedEvent->id,
                            $incomingTiers,
                            null,
                            null,
                            (bool) ($validated['confirm_delete_sold_tiers'] ?? false),
                        );
                        $lockedEvent->setRelation('ticketTiers', $updatedTiers);
                    }

                    $lockedEvent->refresh();
                    $lockedEvent->load(['organizer']);

AuditLogger::forEvent(
                action: 'event.updated',
                user: $user,
                eventId: (string) $event->id,
                oldValues: $event->toArray(),
                newValues: $lockedEvent->toArray(),
                request: $request,
                description: "Event '{$lockedEvent->title}' updated"
            );

            // Audit tier changes - query fresh tiers from DB after transaction
            $updatedTiers = TicketTier::where('event_id', $lockedEvent->id)->orderBy('id')->get();
            $updatedTiersCount = count($updatedTiers);
            $createdTiers = collect($updatedTiers)->filter(fn ($t) => $t->wasRecentlyCreated)->count();

            // Count tiers that existed before the update
            $preExistingCount = $lockedEvent->ticketTiers()->count();
            $deletedTiersCount = max(0, $preExistingCount - $updatedTiersCount + count($validated['ticket_tiers'] ?? []));

            AuditLogger::forEvent(
                action: 'ticket_tier.updated',
                user: $user,
                eventId: (string) $event->id,
                newValues: [
                    'tiers_synced' => $updatedTiersCount,
                    'created' => $createdTiers,
                    'deleted' => $deletedTiersCount,
                ],
                request: $request,
                description: "Ticket tiers synced for event '{$event->title}' - created: {$createdTiers}, deleted: {$deletedTiersCount}"
            );

                    $updatedEvent = $lockedEvent;
                } catch (\Throwable $inner) {
                    { // tier-sync validation after event update must also roll event back
                        try {
                            \App\Support\AbortedConnectionGuard::clear('event_update.compensate');
                            foreach ($eventWrites as $field => $write) {
                                if (in_array($field, ['deleted_at', 'updated_at'], true)) {
                                    continue;
                                }
                                $restore = DB::table('events')
                                    ->where('id', $event->id)
                                    ->whereNull('deleted_at');
                                $restore = $write['set'] === null
                                    ? $restore->whereNull($field)
                                    : $restore->where($field, $write['set']);
                                $restore->update([
                                    $field => $write['before'],
                                    'updated_at' => now(),
                                ]);
                            }
                        } catch (\Throwable $ce) {
                            \Illuminate\Support\Facades\Log::error('event_update.compensation_failed', ['event_id' => $event->id, 'error' => $ce->getMessage()]);
                        }
                    }
                    throw $inner;
                }

                return new EventResource($updatedEvent);
            } catch (\Illuminate\Database\QueryException $e) {
                // Retry on deadlock or serialization failure
                $sqlState = $e->getCode();
                $isDeadlock = in_array($sqlState, ['40001', '40P01', '25P02', '57P01', '08006', '08003', 'serialization_failure'], true);
                if ($isDeadlock) { try { \App\Support\AbortedConnectionGuard::clear('event_update.retry'); } catch (\Throwable) {} }
                $isLockWaitTimeout = $sqlState === 'HY000' && str_contains($e->getMessage(), 'lock');

                if (($isDeadlock || $isLockWaitTimeout) && $attempt < $maxRetries - 1) {
                    \Illuminate\Support\Facades\Log::warning('Deadlock detected, retrying', [
                        'event_id' => $event->id,
                        'attempt' => $attempt + 1,
                        'error' => $e->getMessage(),
                    ]);
                    usleep((int) ($retryDelay * 1000000));
                    $retryDelay *= 2; // exponential backoff

                    continue;
                }

                throw $e;
            }
        }

        // This should never be reached, but just in case
        return response()->json(['message' => 'Failed to update event'], 500);
    }

    /**
     * DELETE /api/organizer/events/:eventId — Soft delete
     */
    public function destroy(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::without('analyticsEventsMetric')->find($eventId) : null;

        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('delete', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you do not own this event'], 403);
        }

        try {
            $deleted = (function () use ($event, $user, $request) {
                $locked = Event::where('id', $event->id)->first();
                if (!$locked) {
                    return null;
                }
                $organizerId = $locked->organizer_id;

                // Deleting an event with sales would bypass the
                // cancel flow (ticket void + refunds + attendee
                // notification). Direct organizers to cancellation.
                $sold = (int) TicketTier::where('event_id', $locked->id)->sum('sold_count');
                $hasPaidSales = DB::table('orders')
                    ->where('event_id', $locked->id)
                    ->whereIn('status', ['completed', 'paid', 'partially_refunded'])
                    ->where('total_amount', '>', 0)
                    ->exists();
                if ($sold > 0 || $hasPaidSales) {
                    throw ValidationException::withMessages([
                        'event' => ['This event has ticket sales and cannot be deleted. Cancel the event instead so attendees are refunded and notified.'],
                    ]);
                }

                // Audit #104: conditional soft-delete — the sales
                // guard is re-evaluated inside the UPDATE, not just
                // in the unlocked reads above, so a checkout landing
                // in between cannot leave a paid order on a deleted
                // event. The post-delete recheck below covers a
                // reservation that commits after this statement's
                // snapshot: checkout re-checks deleted_at after
                // creating its order, and whichever side loses the
                // race compensates (restore here, order removal
                // there).
                $deletedAt = now();
                $deletedRows = DB::table('events')
                    ->where('id', $locked->id)
                    ->whereNull('deleted_at')
                    ->whereNotExists(function ($sub) {
                        $sub->selectRaw('1')->from('ticket_tiers')
                            ->whereColumn('ticket_tiers.event_id', 'events.id')
                            ->where('ticket_tiers.sold_count', '>', 0);
                    })
                    ->whereNotExists(function ($sub) {
                        $sub->selectRaw('1')->from('orders')
                            ->whereColumn('orders.event_id', 'events.id')
                            ->whereIn('orders.status', ['completed', 'paid', 'partially_refunded'])
                            ->where('orders.total_amount', '>', 0);
                    })
                    ->update(['deleted_at' => $deletedAt, 'updated_at' => $deletedAt]);
                if ($deletedRows !== 1) {
                    $fresh = Event::withTrashed()->where('id', $locked->id)->first();
                    if (! $fresh || $fresh->trashed()) {
                        return null;
                    }
                    throw ValidationException::withMessages([
                        'event' => ['This event has ticket sales and cannot be deleted. Cancel the event instead so attendees are refunded and notified.'],
                    ]);
                }
                $soldAfter = (int) TicketTier::where('event_id', $locked->id)->sum('sold_count');
                $paidAfter = DB::table('orders')
                    ->where('event_id', $locked->id)
                    ->whereIn('status', ['completed', 'paid', 'partially_refunded'])
                    ->where('total_amount', '>', 0)
                    ->exists();
                if ($soldAfter > 0 || $paidAfter) {
                    DB::table('events')->where('id', $locked->id)
                        ->where('deleted_at', $deletedAt)
                        ->update(['deleted_at' => null, 'updated_at' => now()]);
                    throw ValidationException::withMessages([
                        'event' => ['This event has ticket sales and cannot be deleted. Cancel the event instead so attendees are refunded and notified.'],
                    ]);
                }
                $locked->deleted_at = $deletedAt;

                AuditLogger::forEvent(
                    action: 'event.deleted',
                    user: $user,
                    eventId: (string) $locked->id,
                    oldValues: $locked->toArray(),
                    request: $request,
                    description: "Event '{$locked->title}' soft deleted"
                );

                return $organizerId;
            })();

            if ($deleted === null) {
                return response()->json(['message' => 'Event not found'], 404);
            }

            try {
                DecrementTotalEventsCreated::dispatch($deleted);
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Failed to dispatch DecrementTotalEventsCreated', ['error' => $e->getMessage()]);
            }

            return response()->json(null, 204);
        } catch (ValidationException $e) {
            return response()->json([
                'message' => $e->validator->errors()->first('event') ?: 'Event cannot be deleted.',
                'errors' => $e->errors(),
            ], 422);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::error('Event delete failed', ['event_id' => $event->id, 'error' => $e->getMessage()]);
            AuditLogger::forEvent(
                action: 'event.delete_failed',
                user: $user,
                eventId: (string) $event->id,
                request: $request,
                description: 'Failed to delete event: ' . $e->getMessage()
            );
            return response()->json(['message' => 'Failed to delete event'], 500);
        }
    }

    /**
     * POST /api/organizer/events/:eventId/restore — Restore a soft-deleted event
     */
    public function restore(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::withTrashed()->find($eventId) : null;

        if (!$event || !$event->trashed()) {
            return response()->json(['message' => 'Event not found or not deleted'], 404);
        }

        try {
            Gate::forUser($user)->authorize('update', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            return response()->json(['message' => 'Forbidden — you do not own this event'], 403);
        }

        $event->restore();

        try {
            IncrementTotalEventsCreated::dispatch($event->organizer_id);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('Failed to dispatch IncrementTotalEventsCreated on restore', ['error' => $e->getMessage()]);
        }

        AuditLogger::forEvent(
            action: 'event.restored',
            user: $user,
            eventId: (string) $event->id,
            oldValues: ['deleted_at' => $event->getRawOriginal('deleted_at')],
            request: $request,
            description: "Event '{$event->title}' restored"
        );

        return response()->json([
            'message' => 'Event restored successfully.',
            'data' => new EventResource($event->load('ticketTiers')),
        ]);
    }

    /**
     * POST /api/organizer/events/:eventId/upload-banner — Upload banner image
     */
    public function uploadBanner(Request $request, $eventId)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::without('analyticsEventsMetric')->find($eventId) : null;

        if (!$event) {
            AuditLogger::forEvent(
                action: 'event.banner_upload_not_found',
                user: $user,
                eventId: (string) $eventId,
                request: $request,
                description: 'Banner upload attempted for non-existent event'
            );
            return response()->json(['message' => 'Event not found'], 404);
        }

        try {
            Gate::forUser($user)->authorize('update', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            AuditLogger::forEvent(
                action: 'event.banner_upload_unauthorized',
                user: $user,
                eventId: (string) $event->id,
                request: $request,
                description: 'Unauthorized banner upload attempt'
            );
            return response()->json(['message' => 'Forbidden — you do not own this event'], 403);
        }

        // Validate file - also check actual image content via getimagesize
        $validator = \Illuminate\Support\Facades\Validator::make($request->all(), [
            'banner' => ['required_without_all:banner_image,image', 'nullable', 'file', 'image', 'mimes:jpeg,jpg,png,gif,webp', 'max:5120'],
            // Also support field name 'banner_image' for compat
            'banner_image' => ['nullable', 'file', 'image', 'mimes:jpeg,jpg,png,gif,webp', 'max:5120'],
            'image' => ['nullable', 'file', 'image', 'mimes:jpeg,jpg,png,gif,webp', 'max:5120'],
        ], [
            'banner.required' => 'Banner image is required.',
            'banner.image' => 'File must be an image.',
            'banner.mimes' => 'Invalid file type. Only jpg, png, gif, webp allowed.',
            'banner.max' => 'File too large. Maximum size is 5MB.',
        ]);

        if ($validator->fails()) {
            $isTooLarge = collect($validator->errors()->all())->contains(fn ($msg) => str_contains(strtolower($msg), 'too large') || str_contains(strtolower($msg), '5mb'));
            return response()->json([
                'message' => 'Validation failed',
                'errors' => $validator->errors(),
            ], $isTooLarge ? 413 : 422);
        }

        $file = $request->file('banner') ?? $request->file('banner_image') ?? $request->file('image');
        if (!$file || !$file->isValid()) {
            return response()->json(['message' => 'Invalid file upload'], 422);
        }

        // Extra size check (in bytes) to ensure 5MB
        if ($file->getSize() > 5 * 1024 * 1024) {
            return response()->json(['message' => 'File too large. Maximum size is 5MB.'], 413);
        }

        // Validate actual image content (not just extension) to prevent malicious upload with spoofed mime
        $imageInfo = @getimagesize($file->getRealPath());
        if (!$imageInfo || !in_array($imageInfo[2], [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_GIF, IMAGETYPE_WEBP], true)) {
            return response()->json(['message' => 'Invalid image content. File is not a valid image.'], 422);
        }
        // Dimension/pixel cap: a small compressed file can expand to
        // a decompression bomb when rendered/decoded downstream.
        [$width, $height] = $imageInfo;
        if ($width > 8000 || $height > 8000 || ($width * $height) > 40000000) {
            return response()->json([
                'message' => 'Validation failed',
                'errors' => ['banner' => ['Banner dimensions are too large. Maximum 8000x8000 and 40 megapixels.']],
            ], 422);
        }

        // Virus scan - uses ClamAV if available, falls back to basic validation
        // Resolved via container for testability (allows mocking via app()->instance)
        try {
            $virusScanner = app(VirusScanner::class);
            $scanResult = $virusScanner->scan($file);

            // Fail closed: if scanner is unavailable, reject the upload rather than
            // silently accepting untrusted files when ClamAV/VirusTotal is down.
            if ($scanResult->scannerEngine === 'unavailable') {
                \Illuminate\Support\Facades\Log::warning('Virus scan unavailable, rejecting upload', [
                    'event_id' => $event->id,
                    'user_id' => $user->id,
                    'reason' => $scanResult->rawOutput,
                ]);

                // A rate-limited scanner (VirusTotal free tier:
                // a few calls/minute, one unknown banner costs
                // report + upload + polls) is a 429 with
                // Retry-After, not a generic 503 — the frontend
                // waits it out and retries instead of failing
                // every banner after the first in a batch.
                // Still fail-closed: nothing is stored unscanned.
                if ($scanResult->retryAfterSeconds !== null) {
                    return response()->json([
                        'message' => 'Security scan rate-limited. Retry shortly.',
                        'error' => $scanResult->rawOutput,
                        'retry_after' => $scanResult->retryAfterSeconds,
                    ], 429)->header('Retry-After', (string) $scanResult->retryAfterSeconds);
                }

                return response()->json([
                    'message' => 'Security scan unavailable. Upload rejected.',
                    'error' => $scanResult->rawOutput,
                ], 503);
            }

            if (!$scanResult->isClean) {
                \Illuminate\Support\Facades\Log::warning('Virus scan detected threat', [
                    'event_id' => $event->id,
                    'user_id' => $user->id,
                    'threat' => $scanResult->threatName,
                    'scanner' => $scanResult->scannerEngine,
                ]);

                return response()->json([
                    'message' => 'File failed security scan. Upload rejected.',
                    'error' => $scanResult->threatName,
                ], 422);
            }

            \Illuminate\Support\Facades\Log::info('Virus scan passed', [
                'event_id' => $event->id,
                'user_id' => $user->id,
                'scanner' => $scanResult->scannerEngine,
            ]);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::error('Virus scan failed, rejecting upload', [
                'event_id' => $event->id,
                'user_id' => $user->id,
                'error' => $e->getMessage(),
            ]);
            return response()->json([
                'message' => 'Security scan failed. Upload rejected.',
            ], 503);
        }
        // Validate Mime by actual content via finfo, not just extension
        $mime = $file->getMimeType();
        $allowedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
        $extByMime = [
            'image/jpeg' => 'jpg',
            'image/jpg' => 'jpg',
            'image/png' => 'png',
            'image/gif' => 'gif',
            'image/webp' => 'webp',
        ];
        if (!in_array($mime, $allowedMimes, true)) {
            // Derive the stored/served MIME from the image content
            // itself, never from the client extension, and never
            // persist a non-allowlisted MIME (polyglot -> stored XSS
            // when served back as Content-Type).
            $info = @getimagesize($file->getRealPath());
            $mime = $info['mime'] ?? null;
            if (!in_array($mime, $allowedMimes, true)) {
                return response()->json(['message' => 'Invalid file type. Only jpg, png, gif, webp allowed.'], 422);
            }
        }

        // Re-encode fail-closed before anything is stored: strips
        // EXIF/GPS and any appended payload/polyglot tail. Animated
        // GIF/WebP keep their frames via container rebuild (see
        // ImageReencoder); undecodable bytes are rejected, never
        // stored raw.
        $rawBytes = file_get_contents($file->getRealPath());
        $bannerBytes = $rawBytes === false
            ? null
            : \App\Support\ImageReencoder::reencode($rawBytes, $mime, $file->getRealPath());
        if ($bannerBytes === null || $bannerBytes === '') {
            return response()->json(['message' => 'Invalid image content. File is not a valid image.'], 422);
        }

        $ext = $extByMime[$mime] ?? strtolower($file->getClientOriginalExtension()) ?: 'jpg';
        // Ensure ext is allowed
        if (!in_array($ext, ['jpg', 'jpeg', 'png', 'gif', 'webp'], true)) {
            $ext = 'jpg';
        }
        if ($ext === 'jpeg') $ext = 'jpg';

        // Versioned path to avoid CDN caching race and concurrent overwrite
        $path = "events/{$event->id}/banner_" . time() . "_" . Str::random(6) . ".{$ext}";

        // Choose disk: s3 if configured, else public
        $disk = $this->resolveDisk();

        // Raw stored value: the accessor hides dead legacy /storage
        // URLs for display, but cleanup still needs the real path.
        $oldUrl = $event->getRawOriginal('banner_image_url');
        $bannerPersisted = false;

        try {
            // Durable storage first choice is S3/R2 when fully
            // configured. Render's local public disk is EPHEMERAL:
            // banners uploaded to it (events 13/15/16/17 on
            // 2026-12-28) returned 404 after the next deploy
            // replaced the container, and uploads racing a deploy
            // reported failure while persisting a dead URL. When
            // S3 is not fully configured — or its write fails —
            // store the bytes in Postgres (event_banners) and
            // serve them from /api/events/{id}/banner, which
            // survives deploys/restarts with no owner env step.
            $url = null;
            $s3Configured = !empty(config('filesystems.disks.s3.key'))
                && !empty(config('filesystems.disks.s3.secret'))
                && !empty(config('filesystems.disks.s3.bucket'));
            // resolveDisk() falls back to the ephemeral public disk
            // when the S3 disk cannot be built at all (prod has AWS_*
            // set but league/flysystem-aws-s3-v3 is not installed, so
            // Storage::disk('s3') throws). Writing the banner there
            // first only to delete it again means a public-disk write
            // failure (read-only/full container) 500s an upload the
            // DB path would have served. Only attempt the S3 write
            // on a disk that really is S3.
            $diskDriver = null;
            try { $diskDriver = $disk->getConfig()['driver'] ?? null; } catch (\Throwable $e) {}
            if ($s3Configured && $diskDriver !== 's3') {
                \Illuminate\Support\Facades\Log::warning('Banner S3 configured but disk is not S3, falling back to DB storage', [
                    'event_id' => $event->id, 'driver' => $diskDriver,
                ]);
            }
            if ($s3Configured && $diskDriver === 's3') {
                // throw=false only converts UnableToWriteFile into a
                // false return; connection/config errors still throw.
                // A thrown put must fall back to DB storage exactly
                // like a false one, not 500 the whole upload.
                try {
                    $stored = $disk->put($path, $bannerBytes, 'public');
                } catch (\Throwable $e) {
                    \Illuminate\Support\Facades\Log::error('Banner S3 put threw, falling back to DB storage', [
                        'event_id' => $event->id, 'path' => $path, 'error' => $e->getMessage(),
                    ]);
                    $stored = false;
                }
                if ($stored === true) {
                    try {
                        $candidate = $disk->url($path);
                    } catch (\Throwable $e) {
                        $candidate = Storage::url($path);
                    }
                    if (!filter_var($candidate, FILTER_VALIDATE_URL)) {
                        $candidate = rtrim(config('app.url') ?? env('APP_URL', 'http://localhost'), '/') . '/storage/' . ltrim($path, '/');
                    }
                    $allowedHosts = array_filter([
                        parse_url(config('app.url'), PHP_URL_HOST),
                        parse_url(config('filesystems.disks.s3.url') ?? '', PHP_URL_HOST),
                        parse_url(config('filesystems.disks.s3.endpoint') ?? '', PHP_URL_HOST),
                        parse_url(env('AWS_URL', ''), PHP_URL_HOST),
                    ]);
                    $urlHost = parse_url($candidate, PHP_URL_HOST);
                    $appHost = parse_url(config('app.url'), PHP_URL_HOST);
                    if ($urlHost && $appHost && $urlHost === $appHost) {
                        // Candidate on the app's own host means AWS_URL
                        // points at Render's ephemeral /storage (event 13,
                        // 2026-12-28): not durable object storage. DB it.
                        \Illuminate\Support\Facades\Log::warning('Banner S3 URL on app host, falling back to DB storage', [
                            'url' => $candidate, 'event_id' => $event->id,
                        ]);
                        try { $disk->delete($path); } catch (\Throwable $e) {}
                    } elseif (empty($allowedHosts) || !$urlHost || in_array($urlHost, $allowedHosts, true)) {
                        $url = $candidate;
                    } else {
                        \Illuminate\Support\Facades\Log::warning('Banner URL host not in allowlist, falling back to DB storage', [
                            'url' => $candidate, 'allowed' => $allowedHosts, 'event_id' => $event->id,
                        ]);
                        try { $disk->delete($path); } catch (\Throwable $e) {}
                    }
                } else {
                    \Illuminate\Support\Facades\Log::error('Banner S3 put failed, falling back to DB storage', [
                        'event_id' => $event->id, 'path' => $path,
                    ]);
                }
            }
            if ($url === null) {
                $url = $this->retryBannerDbWrite(
                    fn () => $this->storeBannerInDatabase($event, $bannerBytes, $mime),
                    $event, $user
                );
            }

            // Single-statement autocommit update (no explicit
            // transaction/lock/observer fan-out — the Neon pooler
            // 25P02 class that broke publish/checkout/edit). If it
            // fails, the catch below deletes the stored file so no
            // orphan remains and the old banner stays live.
            $updated = $this->retryBannerDbWrite(
                fn () => DB::table('events')->where('id', $event->id)->update([
                    'banner_image_url' => $url,
                    'updated_at' => now(),
                ]),
                $event, $user
            );
            if ($updated < 1) {
                throw new \RuntimeException('Banner URL update affected no rows');
            }
            $bannerPersisted = true;
            if (!str_contains($url, '/banner?v=')) {
                try { DB::table('event_banners')->where('event_id', $event->id)->delete(); } catch (\Throwable $e) {}
            }
            $event->forceFill(['banner_image_url' => $url])->syncOriginal();

            // Best-effort only after the banner is persisted:
            // relations/audit/cache must never turn a successful
            // upload into a 500.
            try { $event->load(['ticketTiers', 'organizer']); } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Banner upload relation load failed', ['event_id' => $event->id, 'error' => $e->getMessage()]);
            }
            try {
                \App\Services\AdminDashboardCacheService::invalidateOverview();
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Banner upload cache invalidate failed', ['event_id' => $event->id, 'error' => $e->getMessage()]);
            }
            try {
                AuditLogger::forEvent(
                    action: 'event.banner_uploaded',
                    user: $user,
                    eventId: (string) $event->id,
                    newValues: ['banner_image_url' => $url],
                    request: $request,
                    description: "Banner uploaded for event '{$event->title}'"
                );
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Banner upload audit failed', ['event_id' => $event->id, 'error' => $e->getMessage()]);
            }

            // Optionally delete old if different path
            if ($oldUrl && $oldUrl !== $url) {
                $oldPath = $this->extractStoragePath($oldUrl);
                // Only ever delete this event's own banner file —
                // a poisoned banner_image_url (events/../avatars/…)
                // must not turn upload into arbitrary storage deletion.
                if ($oldPath && $oldPath !== $path
                    && preg_match('#^events/' . (int) $event->id . '/banner_[A-Za-z0-9_]+\.(jpg|jpeg|png|gif|webp)$#', $oldPath)) {
                    try { $disk->delete($oldPath); } catch (\Throwable $e) {}
                    if (($disk->getConfig()['driver'] ?? null) !== 's3'
                        && !empty(config('filesystems.disks.s3.key'))
                        && !empty(config('filesystems.disks.s3.secret'))
                        && !empty(config('filesystems.disks.s3.bucket'))) {
                        try { Storage::disk('s3')->delete($oldPath); } catch (\Throwable $e) {}
                    }
                }
            }

            return new EventResource($event);
        } catch (\Throwable $e) {
            if (!$bannerPersisted) {
                try { $disk->delete($path); } catch (\Throwable $ignored) {}
            }
            \Illuminate\Support\Facades\Log::error('Banner upload failed', ['event_id' => $event->id, 'error' => $e->getMessage()]);
            $debug = app()->hasDebugModeEnabled();
            return response()->json([
                'message' => 'Failed to upload banner',
                'error' => $debug ? $e->getMessage() : 'An internal error occurred.',
            ], 500);
        }
    }

    /**
     * Resolve organizer for user (handles both user_id and userId columns)
     */
    private function resolveOrganizer($user): ?Organizer
    {
        // Prefer relationship
        $organizer = $user->organizer;
        if ($organizer) {
            return $organizer;
        }
        // Fallback query
        return Organizer::where('user_id', $user->id)->orWhere('userId', $user->id)->first();
    }

    /**
     * Map validated data to event attributes
     */
    private function mapEventData(array $validated, $organizerId, bool $isUpdate = false): array
    {
        $map = [];

        if (isset($validated['title'])) {
            $map['title'] = $validated['title'];
        }
        if (array_key_exists('description', $validated)) {
            // PRD 272: sanitize rich-text server-side before storing
            // (allowlist; strips script/handlers/javascript: URLs).
            $map['description'] = $validated['description'] === null
                ? null
                : HtmlSanitizer::clean($validated['description']);
        }
        if (isset($validated['category'])) {
            $map['category'] = $validated['category'];
        }
        if (isset($validated['start_datetime'])) {
            $map['start_datetime'] = $validated['start_datetime'];
        }
        if (isset($validated['end_datetime'])) {
            $map['end_datetime'] = $validated['end_datetime'];
        }
        if (isset($validated['venue_name'])) {
            $map['venue_name'] = $validated['venue_name'];
        }
        if (array_key_exists('venue_address', $validated)) {
            $map['venue_address'] = $validated['venue_address'];
        }
        if (isset($validated['capacity'])) {
            $map['capacity'] = (int) $validated['capacity'];
        }
        if (isset($validated['status'])) {
            $map['status'] = $validated['status'];
        }
        if (array_key_exists('is_public', $validated)) {
            $map['is_public'] = (bool) $validated['is_public'];
        } elseif (array_key_exists('isPublic', $validated)) {
            $map['is_public'] = (bool) $validated['isPublic'];
        }
        // banner_image_url only via upload-banner, ignore direct payload to prevent external URL injection
        // if (isset($validated['banner_image_url'])) { $map['banner_image_url'] = $validated['banner_image_url']; }
        // For create, ensure required organizer linkage
        if (!$isUpdate) {
            $map['organizer_id'] = $organizerId;
            // user_id is set by the caller from the already-loaded
            // organizer model — no Organizer::find read here (a
            // swallowed read failure is a transaction-poison class).
        }

        return $map;
    }

    /**
     * Map tier data to model attributes
     */
    private function mapTierData(array $tierData, $eventId, int $index = 0, bool $isUpdate = false): array
    {
        // Handle camelCase inside tier
        $name = $tierData['name'] ?? null;
        $price = $tierData['price'] ?? $tierData['amount'] ?? null;
        $quantity = $tierData['quantity'] ?? $tierData['capacity'] ?? null;
        $salesStart = $tierData['sales_start_date'] ?? $tierData['salesStartDate'] ?? null;
        $salesEnd = $tierData['sales_end_date'] ?? $tierData['salesEndDate'] ?? null;
        $earlyBirdPrice = $tierData['early_bird_price'] ?? $tierData['earlyBirdPrice'] ?? null;
        $earlyBirdEndDate = $tierData['early_bird_end_date'] ?? $tierData['earlyBirdEndDate'] ?? null;

        $payload = [
            'event_id' => $eventId,
            'name' => $name,
            'price' => $price !== null ? (float) $price : 0,
            'quantity' => $quantity !== null && $quantity !== '' ? (int) $quantity : null,
            'sales_start_date' => $salesStart,
            'sales_end_date' => $salesEnd,
            'early_bird_price' => $earlyBirdPrice !== null ? (float) $earlyBirdPrice : null,
            'early_bird_end_date' => $earlyBirdEndDate,
            'tier_order' => $tierData['tier_order'] ?? $index,
            'is_active' => $tierData['is_active'] ?? true,
            'currency' => strtoupper((string) ($tierData['currency'] ?? 'NGN')),
            'status' => $tierData['status'] ?? 'published',
            'benefits_description' => $tierData['benefits_description'] ?? null,
            'description' => $tierData['benefits_description'] ?? $tierData['description'] ?? null,
            'benefits' => $tierData['benefits'] ?? null,
            'tier_image_url' => $tierData['tier_image_url'] ?? null,
            'max_per_customer' => $tierData['max_per_customer'] ?? null,
        ];

        // Remove nulls that shouldn't overwrite on update? Keep for create
        if ($isUpdate) {
            // On update, allow partial but keep existing if not provided
            // Filter out null quantity handling above already
        }

        // Ensure id not mass assigned on create
        if (isset($tierData['id']) && !$isUpdate) {
            unset($payload['id']);
        }

        return $payload;
    }

    /**
     * Retry a single-statement banner DB write on Neon-pooler
     * aborted/connection states (25P02 et al.), clearing the
     * inherited transaction state between attempts. Idempotent:
     * upsert by event_id / same-value URL update.
     */
    private function retryBannerDbWrite(callable $write, $event, $user)
    {
        $attempt = 0;
        while (true) {
            try {
                return $write();
            } catch (\Illuminate\Database\QueryException $e) {
                $state = (string) ($e->errorInfo[0] ?? $e->getCode());
                if (++$attempt >= 3 || !in_array($state, ['25P02', '40001', '40P01', '57P01', '08006', '08003'], true)) {
                    throw $e;
                }
                \Illuminate\Support\Facades\Log::warning('Banner DB write retry', [
                    'event_id' => $event->id, 'attempt' => $attempt, 'sqlstate' => $state,
                ]);
                \App\Support\AbortedConnectionGuard::clear('event.banner_upload', (string) $user->id);
            }
        }
    }

    /**
     * Store banner bytes in Postgres and return the serving URL.
     * Single upsert statement (autocommit; no transaction/lock).
     */
    private function storeBannerInDatabase($event, string $bytes, string $mime): string
    {
        if ($bytes === '') {
            throw new \RuntimeException('Failed to read uploaded banner');
        }
        $hash = hash('sha256', $bytes);
        // PDO_PGSQL binds strings as text; raw JPEG bytes (NULs)
        // into bytea need the hex format + cast.
        $data = DB::connection()->getDriverName() === 'pgsql'
            ? DB::raw("'\\x" . bin2hex($bytes) . "'::bytea")
            : $bytes;
        DB::table('event_banners')->upsert(
            [[
                'event_id' => $event->id,
                'mime_type' => $mime,
                'data' => $data,
                'sha256' => $hash,
                'created_at' => now(),
                'updated_at' => now(),
            ]],
            ['event_id'],
            ['mime_type', 'data', 'sha256', 'updated_at']
        );

        return rtrim(config('app.url') ?? env('APP_URL', 'http://localhost'), '/')
            . "/api/events/{$event->id}/banner?v=" . substr($hash, 0, 12);
    }

    /**
     * GET /api/events/{event}/banner — serve DB-stored banner bytes.
     * Public: only for published/public events, mirroring discovery.
     */
    public function showBanner($eventId)
    {
        $row = DB::table('event_banners')
            ->join('events', 'events.id', '=', 'event_banners.event_id')
            ->where('event_banners.event_id', $eventId)
            ->where('events.status', 'published')
            ->where('events.is_public', true)
            ->whereNull('events.deleted_at')
            ->select(['event_banners.mime_type', 'event_banners.data', 'event_banners.sha256'])
            ->first();
        if (!$row) {
            return response()->json(['message' => 'Banner not found'], 404);
        }
        $data = is_resource($row->data) ? stream_get_contents($row->data) : $row->data;
        if (is_string($data) && str_starts_with($data, '\\x')) {
            $data = hex2bin(substr($data, 2));
        }

        return response($data, 200, [
            'Content-Type' => $row->mime_type,
            'Content-Length' => strlen($data),
            'Cache-Control' => 'public, max-age=31536000, immutable',
            'ETag' => '"' . $row->sha256 . '"',
            'X-Content-Type-Options' => 'nosniff',
            // Uploaded bytes must never execute as a document (e.g. SVG
            // script) when navigated to directly.
            'Content-Security-Policy' => "default-src 'none'; sandbox",
        ]);
    }

    private function resolveDisk()
    {
        try {
            // Full credentials required: key+bucket without the
            // secret chose a broken S3 disk over working public
            // storage, and throw=false hid the failed writes.
            $s3Configured = !empty(config('filesystems.disks.s3.key'))
                && !empty(config('filesystems.disks.s3.secret'))
                && !empty(config('filesystems.disks.s3.bucket'));
            return $s3Configured ? Storage::disk('s3') : Storage::disk('public');
        } catch (\Throwable $e) {
            return Storage::disk('public');
        }
    }

    private function extractStoragePath(?string $url): ?string
    {
        if (!$url) return null;
        if (str_starts_with($url, 'events/')) {
            return $url;
        }
        $path = parse_url($url, PHP_URL_PATH);
        if (!$path) return null;
        $path = ltrim($path, '/');
        if (str_starts_with($path, 'storage/')) {
            $path = substr($path, 8);
        }
        $pos = strpos($path, 'events/');
        return $pos !== false ? substr($path, $pos) : null;
    }
}
