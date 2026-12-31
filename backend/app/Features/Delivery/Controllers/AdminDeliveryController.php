<?php

namespace App\Features\Delivery\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Jobs\SendTicketDeliveryJob;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Delivery\Services\TicketResendService;
use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

/**
 * Admin delivery dashboard backend (role:admin on every route).
 *
 * Contract:
 *  GET  /api/admin/delivery/events?status=&channel=&ticket_id=&user_id=&event_id=&search=&per_page=&page=
 *       -> {data: [DeliveryEvent], meta: {current_page,last_page,per_page,total}}
 *  GET  /api/admin/delivery/stats
 *       -> {data: {total, by_status:{}, by_channel:{}, due_for_retry, success_rate}}
 *  GET  /api/admin/delivery/events/{id}
 *       -> {data: DeliveryEvent & {ticket:{id,ticket_id,status,fraud_held}|null,
 *                                  user:{id,name,email}|null}}
 *  POST /api/admin/delivery/events/{id}/resend {channel?, recipient?}
 *       -> {data: {message, delivery_event_id, status, channel, next_retry_at}}
 *          (guarded canonical resend for the event's ticket)
 *  POST /api/admin/delivery/events/{id}/retry
 *       -> {data: {message, delivery_event_id, status, channel, next_retry_at}}
 *          (re-queues this failed/pending event itself)
 * Aliases: GET /api/admin/delivery (= events list),
 *          GET /api/admin/delivery/{id} (= detail).
 * DeliveryEvent shape: see DeliveryController::present().
 * Resend/retry are audit-logged (admin_delivery_resend/_retry).
 */
class AdminDeliveryController extends Controller
{
    public function index(Request $request)
    {
        $validated = $request->validate([
            'status' => ['nullable', 'string', 'max:50'],
            'channel' => ['nullable', 'in:email,sms,dashboard'],
            'ticket_id' => ['nullable', 'string', 'max:100'],
            'user_id' => ['nullable', 'string', 'max:100'],
            'event_id' => ['nullable', 'string', 'max:100'],
            'search' => ['nullable', 'string', 'max:100'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
            'start_date' => ['nullable', 'date_format:Y-m-d'],
            'end_date' => ['nullable', 'date_format:Y-m-d'],
        ]);

        $query = DeliveryEvent::query()->orderByDesc('created_at')->orderByDesc('id');

        foreach (['status', 'channel'] as $field) {
            if (! empty($validated[$field])) {
                $query->where($field, $validated[$field]);
            }
        }
        // UUID columns are only compared with UUIDs (PG cast safety);
        // a non-UUID filter simply matches nothing via ticket code.
        if (! empty($validated['ticket_id'])) {
            $ticket = Ticket::resolveByCode($validated['ticket_id']);
            $query->where('ticket_id', $ticket?->id ?? '00000000-0000-0000-0000-000000000000');
        }
        // Type-safe filters: user_id is a UUID column, event_id a
        // bigint — comparing either with the wrong shape is a PG
        // invalid-input 500, so mismatches match nothing.
        if (! empty($validated['user_id'])) {
            Str::isUuid($validated['user_id'])
                ? $query->where('user_id', $validated['user_id'])
                : $query->whereRaw('1 = 0');
        }
        if (! empty($validated['event_id'])) {
            ctype_digit((string) $validated['event_id'])
                ? $query->where('event_id', $validated['event_id'])
                : $query->whereRaw('1 = 0');
        }
        if (! empty($validated['start_date'])) {
            $query->whereDate('created_at', '>=', $validated['start_date']);
        }
        if (! empty($validated['end_date'])) {
            $query->whereDate('created_at', '<=', $validated['end_date']);
        }
        if (! empty($validated['search'])) {
            // PRD 203: search by ticket ID or recipient email. The
            // recipient column is encrypted at rest, so email search
            // resolves through the owning user instead of LIKE-ing
            // ciphertext (which could never match).
            $pattern = \App\Support\LikeSearch::pattern(Str::lower($validated['search']));
            $query->where(function ($q) use ($pattern) {
                $q->whereRaw("LOWER(ticket_reference) LIKE ? ESCAPE '!'", [$pattern])
                    ->orWhereIn('user_id', \App\Models\User::query()
                        ->whereRaw("LOWER(email) LIKE ? ESCAPE '!'", [$pattern])
                        ->select('id'));
            });
        }

        $events = $query->paginate(min((int) ($validated['per_page'] ?? 25), 100));

        return response()->json([
            'data' => collect($events->items())->map(fn (DeliveryEvent $d) => DeliveryController::present($d))->all(),
            'meta' => [
                'current_page' => $events->currentPage(),
                'last_page' => $events->lastPage(),
                'per_page' => $events->perPage(),
                'total' => $events->total(),
            ],
        ]);
    }

    public function stats()
    {
        $byStatus = DeliveryEvent::query()
            ->selectRaw('status, COUNT(*) as c')->groupBy('status')
            ->pluck('c', 'status')->map(fn ($c) => (int) $c)->all();
        $byChannel = DeliveryEvent::query()
            ->selectRaw('channel, COUNT(*) as c')->groupBy('channel')
            ->pluck('c', 'channel')->map(fn ($c) => (int) $c)->all();

        $total = array_sum($byStatus);
        $sent = ($byStatus['sent'] ?? 0) + ($byStatus['delivered'] ?? 0) + ($byStatus['opened'] ?? 0);
        $due = DeliveryEvent::whereIn('status', ['pending', 'failed'])
            ->whereColumn('attempt_count', '<', 'max_attempts')
            ->where(fn ($q) => $q->whereNull('next_retry_at')->orWhere('next_retry_at', '<=', now()))
            ->count();

        return response()->json([
            'data' => [
                'total' => $total,
                'by_status' => $byStatus,
                'by_channel' => $byChannel,
                'due_for_retry' => $due,
                'success_rate' => $total > 0 ? round($sent / $total * 100, 1) : 0.0,
                // PRD 203 header cards.
                'delivered_last_24h' => DeliveryEvent::whereIn('status', ['sent', 'delivered', 'opened'])
                    ->where('created_at', '>=', now()->subDay())->count(),
                'failed' => $byStatus['failed'] ?? 0,
                // Average create->delivered seconds over the most recent
                // 1000 delivered events (null when none delivered yet).
                'avg_delivery_seconds' => $this->avgDeliverySeconds(),
            ],
        ]);
    }

    private function avgDeliverySeconds(): ?float
    {
        $rows = DeliveryEvent::whereNotNull('delivered_at')
            ->orderByDesc('delivered_at')->limit(1000)
            ->get(['created_at', 'delivered_at']);
        if ($rows->isEmpty()) {
            return null;
        }
        $seconds = $rows->map(fn (DeliveryEvent $d) => max(0, $d->created_at->diffInSeconds($d->delivered_at)));

        return round($seconds->avg(), 1);
    }

    public function show(string $id)
    {
        $event = $this->findEvent($id);
        if (! $event) {
            return response()->json(['message' => 'Delivery event not found.'], 404);
        }

        $ticket = $event->ticket_id ? Ticket::find($event->ticket_id) : null;
        $user = $event->user_id ? \App\Models\User::find($event->user_id) : null;

        return response()->json([
            'data' => array_merge(DeliveryController::present($event), [
                'ticket' => $ticket ? [
                    'id' => $ticket->id,
                    'ticket_id' => $ticket->ticket_id,
                    'status' => $ticket->status,
                    'display_status' => $ticket->displayStatus(),
                    'fraud_held' => $ticket->fraudHeld(),
                    'event_id' => $ticket->event_id,
                    'order_id' => $ticket->order_id,
                ] : null,
                'user' => $user ? [
                    'id' => $user->id,
                    'name' => $user->name,
                    'email' => $user->email,
                ] : null,
            ]),
        ]);
    }

    public function resend(Request $request, string $id)
    {
        $validated = $request->validate([
            'channel' => ['nullable', 'in:email,sms,dashboard'],
            'recipient' => ['nullable', 'string', 'max:255'],
        ]);

        $event = $this->findEvent($id);
        if (! $event) {
            return response()->json(['message' => 'Delivery event not found.'], 404);
        }

        $ticket = $event->ticket_id ? Ticket::with(['order', 'user'])->find($event->ticket_id) : null;
        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        $result = app(TicketResendService::class)->resend(
            $ticket,
            $validated['channel'] ?? $event->channel,
            $validated['recipient'] ?? null,
            $request->user()
        );

        $this->audit($request, 'admin_delivery_resend', $event, [
            'ticket_id' => $ticket->id,
            'channel' => $validated['channel'] ?? $event->channel,
            'ok' => $result['ok'],
            'reason' => $result['reason'],
        ]);

        if (! $result['ok']) {
            return response()->json([
                'message' => $result['message'],
                'reason' => $result['reason'],
            ], $result['http']);
        }

        return $this->queuedResponse($result['event'], $result['message']);
    }

    public function retry(Request $request, string $id)
    {
        $event = $this->findEvent($id);
        if (! $event) {
            return response()->json(['message' => 'Delivery event not found.'], 404);
        }

        if (! in_array($event->status, ['failed', 'pending'], true)) {
            return response()->json([
                'message' => 'Only failed or pending delivery events can be retried.',
                'reason' => 'not_retryable',
            ], 422);
        }

        if ($event->attempt_count >= $event->max_attempts) {
            return response()->json([
                'message' => 'Maximum delivery attempts exceeded. Contact support.',
                'reason' => 'max_attempts_exceeded',
            ], 400);
        }

        $ticket = $event->ticket_id ? Ticket::with(['order', 'user', 'event', 'ticketTier'])->find($event->ticket_id) : null;
        if (! $ticket) {
            // Never resend a stored body/recipient for a ticket that
            // no longer exists (purged/deleted): the stored payload
            // may carry the ticket reference being destroyed.
            $this->audit($request, 'admin_delivery_retry', $event, ['ok' => false, 'reason' => 'ticket_not_found']);

            return response()->json([
                'message' => 'Ticket not found.',
                'reason' => 'ticket_not_found',
            ], 404);
        }
        if ($ticket && ($ticket->fraudHeld()
            || in_array($ticket->status, ['void', 'purged', 'checked_in'], true)
            || in_array($ticket->refund_status, ['refunded', 'fully_refunded', 'charged_back', 'voided'], true)
            || ($ticket->order && in_array($ticket->order->status, ['refunded', 'chargeback', 'partially_refunded'], true)))) {
            $this->audit($request, 'admin_delivery_retry', $event, ['ok' => false, 'reason' => 'ticket_blocked']);

            return response()->json([
                'message' => 'Cannot retry delivery for a blocked ticket.',
                'reason' => 'ticket_blocked',
            ], 403);
        }

        // Conditional claim on the observed attempt_count/status:
        // concurrent retries cannot both increment and dispatch
        // (the canonical resend path claims the same way).
        $claimed = DeliveryEvent::whereKey($event->id)
            ->where('attempt_count', $event->attempt_count)
            ->whereIn('status', ['failed', 'pending'])
            ->update([
                'status' => 'pending',
                'attempt_count' => $event->attempt_count + 1,
                'last_attempt_at' => now(),
                'next_retry_at' => now()->addMinutes(5),
                'error_message' => null,
                'updated_at' => now(),
            ]);
        if ($claimed !== 1) {
            return response()->json([
                'message' => 'Delivery retry already in progress.',
                'reason' => 'retry_in_progress',
            ], 409);
        }
        $event->refresh();

        $payload = app(TicketResendService::class)->jobPayload($ticket, $event->channel, $event->recipient, $event);
        if ($event->channel === 'email') {
            $payload['to'] = $event->recipient;
            $payload['subject'] = $event->subject ?? $payload['subject'];
            $payload['body'] = $event->body ?? $payload['body'];
        }

        SendTicketDeliveryJob::dispatch($event->channel, $payload)->afterCommit();

        $this->audit($request, 'admin_delivery_retry', $event, ['ok' => true]);

        return $this->queuedResponse($event->fresh(), 'Delivery retry initiated.');
    }

    private function findEvent(string $id): ?DeliveryEvent
    {
        // delivery_events.id is a bigint; never cast-compare junk on PG.
        if (! ctype_digit($id)) {
            return null;
        }

        return DeliveryEvent::find($id);
    }

    private function queuedResponse(DeliveryEvent $event, string $message)
    {
        return response()->json([
            'data' => [
                'message' => $message,
                'delivery_event_id' => $event->id,
                'status' => $event->status,
                'channel' => $event->channel,
                'next_retry_at' => $event->next_retry_at?->toDateTimeString(),
            ],
        ]);
    }

    private function audit(Request $request, string $action, DeliveryEvent $event, array $metadata): void
    {
        // Best-effort: the job is already dispatched by the time
        // this runs on the success path; an audit failure must not
        // 500 a landed resend/retry (caller would retry and
        // double-send).
        try {
            AuditLog::create([
            'user_id' => $request->user()?->id,
            'action' => $action,
            'target_type' => 'delivery_event',
            'target_id' => (string) $event->id,
                'metadata' => $metadata,
                'ip_address' => $request->ip(),
            ]);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('admin_delivery audit failed', [
                'action' => $action, 'error' => $e->getMessage(),
            ]);
        }
    }
}
