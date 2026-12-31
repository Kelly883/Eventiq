<?php

namespace App\Features\admin\Support;

use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\Notifications\Services\InboxNotificationService;
use App\Features\Refunds\Enums\RefundMethodEnum;
use App\Features\Refunds\Enums\RefundReasonEnum;
use App\Features\Refunds\Enums\RefundStatusEnum;
use App\Features\Refunds\Jobs\ProcessRefundJob;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Cancelling an event is a financial operation, not a status flip:
 * every still-valid ticket is voided, every paid ticket is made
 * whole (reason event_cancelled, pre-approved and queued for the
 * gateway via ProcessRefundJob), and attendees + organizer are
 * notified. A ticket already partially refunded — completed or
 * in-flight refund request, or a gateway-only partial refund on
 * the payment — gets a TOP-UP for the remainder only, never a
 * second full refund and never nothing. Idempotent per ticket:
 * amounts already refunded/committed are subtracted first.
 */
class EventCancellationService
{
    public function __construct(private AuditLogService $auditLogService)
    {
    }

    /** True when cancelling would move money (paid orders exist). */
    public function hasPaidSales(Event $event): bool
    {
        return DB::table('orders')
            ->where('event_id', $event->id)
            ->whereIn('status', ['completed', 'paid', 'partially_refunded'])
            ->where('total_amount', '>', 0)
            ->exists();
    }

    /**
     * @param  bool  $approvalExecuted  True only when a second admin
     *                                 approved this cancellation (maker-checker execution).
     *                                 Without it, paid sales discovered under the event
     *                                 lock abort the cancellation (audit #102).
     * @return array{tickets_voided:int, refunds_queued:int, attendees_notified:int}
     *
     * @throws EventCancellationRequiresApprovalException
     */
    public function cancel(Event $event, string $reason, ?User $actor, bool $approvalExecuted = false): array
    {
        // #69 residual: chunks previously ran as DB::transaction
        // blocks nested (savepoints) inside the maker-checker
        // approval transaction, so the whole cancellation was
        // still one multi-statement transaction holding locks —
        // and explicit transactions abort on the Neon pooler
        // (25P02). Now there is no explicit transaction anywhere
        // in this path: the event is claimed by one conditional
        // UPDATE (with the #102 paid-sales guard inside the same
        // statement), tickets are processed in autocommit chunks
        // of 100 with per-chunk preloads, and every per-ticket
        // write is conditional/idempotent (refund before void, so
        // a crash mid-ticket is healed by re-running: the ticket
        // is still eligible and the active refund is subtracted).
        $claim = DB::table('events')
            ->where('id', $event->id)
            ->where('status', '!=', 'cancelled');
        if (! $approvalExecuted) {
            // Audit #102: a first paid sale landing between the
            // controller's unlocked check and this claim must not
            // be refunded under single-admin authority.
            $claim->whereNotExists(function ($sub) {
                $sub->selectRaw('1')->from('orders')
                    ->whereColumn('orders.event_id', 'events.id')
                    ->whereIn('orders.status', ['completed', 'paid', 'partially_refunded'])
                    ->where('orders.total_amount', '>', 0);
            });
        }
        $claimed = $claim->update([
            'status' => 'cancelled',
            'moderated_by' => $actor?->id,
            'moderated_at' => now(),
            'moderation_reason' => $reason,
            'updated_at' => now(),
        ]) === 1;

        $event = Event::whereKey($event->id)->firstOrFail();
        if (! $claimed && $event->status !== 'cancelled') {
            throw new EventCancellationRequiresApprovalException(
                'Cancelling an event with paid sales requires second admin approval.'
            );
        }
        if (! $claimed && ! $approvalExecuted && $this->hasPaidSales($event)) {
            // Already cancelled (by an approved run or a crashed
            // one): resuming the money movement still needs the
            // second-admin authority, not a bare re-run.
            throw new EventCancellationRequiresApprovalException(
                'Cancelling an event with paid sales requires second admin approval.'
            );
        }

        $voided = 0;
        $refundsQueued = 0;
        $refundIds = [];
        $attendeeUserIds = [];
        $gatewayOnlyAllocated = [];
        $hasRefundStatus = Schema::hasColumn('tickets', 'refund_status');

        // Keyset paging by id (no ever-growing processed-id list).
        // Two sweeps: the second catches tickets inserted behind
        // the cursor during the first; re-processing is idempotent
        // (active/completed refunds are subtracted, voiding is a
        // conditional UPDATE, refund creation is keyed).
        for ($sweep = 0; $sweep < 2; $sweep++) {
            $cursor = null;
            while (true) {
            // Valid/checked-in tickets, plus void tickets that were
            // voided by a (partial) refund: those holders are still
            // owed the remainder. Void for any other reason
            // (fraud/manual) is not refunded.
            $tickets = Ticket::where('event_id', $event->id)
                ->where(function ($q) {
                    $q->whereIn('status', ['valid', 'checked_in'])
                        ->orWhere(function ($void) {
                            $void->where('status', 'void')
                                ->whereExists(function ($sub) {
                                    $sub->selectRaw('1')->from('refund_requests')
                                        ->whereColumn('refund_requests.ticket_id', 'tickets.id')
                                        ->where('refund_requests.status', RefundStatusEnum::COMPLETED->value)
                                        ->whereNull('refund_requests.deleted_at');
                                });
                        });
                })
                ->when($cursor !== null, fn ($q) => $q->where('id', '>', $cursor))
                ->with(['order.items', 'order' => fn ($q) => $q->withCount('tickets')])
                ->orderBy('id')
                ->limit(100)
                ->get();

            if ($tickets->isEmpty()) {
                break;
            }
            $cursor = $tickets->last()->id;

            // Preload per chunk (#69): payment per order, refunds per
            // ticket, completed-refund sum per order.
            $orderIds = $tickets->pluck('order_id')->filter()->unique()->all();
            $paymentsByOrder = Payment::whereIn('order_id', $orderIds)
                ->whereIn('status', ['success', 'partially_refunded'])
                ->orderByRaw("CASE WHEN status = 'success' THEN 0 ELSE 1 END")
                ->orderByDesc('created_at')
                ->get()->groupBy('order_id')
                ->map(fn ($rows) => $rows->first());
            $refundsByTicket = RefundRequest::whereIn('ticket_id', $tickets->pluck('id')->all())
                ->whereIn('status', array_merge(
                    RefundStatusEnum::activeValues(),
                    [RefundStatusEnum::COMPLETED->value]
                ))
                ->get()->groupBy('ticket_id');
            $completedByOrder = RefundRequest::whereIn('order_id', $orderIds)
                ->where('status', RefundStatusEnum::COMPLETED->value)
                ->groupBy('order_id')
                ->selectRaw('order_id, COALESCE(SUM(COALESCE(approved_amount, refund_amount, requested_amount, 0)),0) as total')
                ->pluck('total', 'order_id');

            $chunkVoided = 0;
            $chunkRefundsQueued = 0;
            $chunkRefundIds = [];
            $chunkAttendeeUserIds = [];

            foreach ($tickets as $ticket) {
                $amount = $this->amountPaidForTicket($ticket);
                $orderPaid = $ticket->order
                    && in_array($ticket->order->status, ['completed', 'paid', 'partially_refunded'], true);

                $topUpQueued = false;
                if ($amount > 0 && $orderPaid) {
                    $payment = $paymentsByOrder[$ticket->order_id] ?? null;
                    $ticketRefunds = $refundsByTicket[$ticket->id] ?? collect();
                    $refundAmountOf = fn ($r) => (float) ($r->approved_amount ?? $r->refund_amount ?? $r->requested_amount ?? 0);
                    $completedForTicket = $ticketRefunds
                        ->filter(fn ($r) => ($r->status?->value ?? (string) $r->status) === RefundStatusEnum::COMPLETED->value)
                        ->sum($refundAmountOf);
                    $active = $ticketRefunds
                        ->first(fn ($r) => in_array($r->status?->value ?? (string) $r->status, RefundStatusEnum::activeValues(), true));
                    $activeAmount = $active ? $refundAmountOf($active) : 0.0;

                    // Gateway-only partial refunds (dashboard refund,
                    // no refund request): recorded on the payment
                    // beyond completed requests for the order. The
                    // payer is the same across the order's tickets,
                    // so allocating it against this loop's tickets
                    // keeps the order total exact.
                    $completedForOrder = (float) ($completedByOrder[$ticket->order_id] ?? 0);
                    $gatewayOnly = max(0.0, (float) ($payment?->refunded_amount ?? 0) - $completedForOrder);
                    $alreadyAllocated = $gatewayOnlyAllocated[$ticket->order_id] ?? 0.0;
                    $gatewayForTicket = min(
                        max(0.0, $gatewayOnly - $alreadyAllocated),
                        max(0.0, $amount - $completedForTicket - $activeAmount)
                    );
                    $gatewayOnlyAllocated[$ticket->order_id] = $alreadyAllocated + $gatewayForTicket;

                    $due = round($amount - $completedForTicket - $activeAmount - $gatewayForTicket, 2);

                    if ($due > 0.005 && $active
                        && ($active->status?->value ?? (string) $active->status) === RefundStatusEnum::PENDING->value) {
                        // Not yet approved/queued: fold the top-up
                        // into the pending request and approve it
                        // under the cancellation decision.
                        $newAmount = round($activeAmount + $due, 2);
                        // Conditional on the refund still being
                        // pending at the amount we read: a
                        // concurrent approval/refund must not be
                        // overwritten by this fold.
                        $folded = DB::table('refund_requests')
                            ->where('id', $active->id)
                            ->where('status', RefundStatusEnum::PENDING->value)
                            ->whereRaw(
                                'CAST(COALESCE(approved_amount, refund_amount, requested_amount, 0) AS DECIMAL(12,2)) = ?',
                                [$activeAmount]
                            )
                            ->update([
                                'refund_amount' => $newAmount,
                                'approved_amount' => $newAmount,
                                'requested_amount' => $newAmount,
                                'original_amount' => $amount,
                                'refund_percentage' => round($newAmount / $amount * 100, 2),
                                'reason' => RefundReasonEnum::EVENT_CANCELLED->value,
                                'explanation' => $reason,
                                'status' => RefundStatusEnum::APPROVED->value,
                                'approved_by' => $actor?->id,
                                'approved_at' => now(),
                                'reviewed_at' => now(),
                                'payment_id' => $active->payment_id ?? $payment?->id,
                                'updated_at' => now(),
                            ]);
                        if ($folded === 1) {
                            $chunkRefundIds[] = $active->id;
                            $chunkRefundsQueued++;
                        } else {
                            // Lost the fold race: adopt the winner
                            // for dispatch, or record the top-up
                            // marker on whatever state it is in now.
                            $fresh = RefundRequest::whereKey($active->id)->first();
                            if ($fresh && ($fresh->status?->value ?? (string) $fresh->status) === RefundStatusEnum::APPROVED->value) {
                                $chunkRefundIds[] = $fresh->id;
                            } elseif ($fresh) {
                                $this->markTopUpDue($fresh, $due);
                            }
                        }
                        $topUpQueued = true;
                    } elseif ($due > 0.005 && $active) {
                        // Approved/processing/failed: a second active
                        // refund would violate the one-active index
                        // and its gateway intent may already exist.
                        // Record the remainder due; ProcessRefundJob
                        // queues it as a top-up when this refund
                        // completes.
                        $this->markTopUpDue($active, $due);
                        $topUpQueued = true;
                    } elseif ($due > 0.005) {
                        $isTopUp = $completedForTicket > 0 || $gatewayForTicket > 0;
                        $idempotencyKey = 'event-cancel:'.$event->id.':'.$ticket->id
                            .($isTopUp ? ':topup:'.number_format($completedForTicket + $gatewayForTicket, 2, '.', '') : '');
                        try {
                            $refund = RefundRequest::create([
                            'ticket_id' => $ticket->id,
                            'order_id' => $ticket->order_id,
                            'user_id' => $ticket->user_id,
                            'guest_email' => $ticket->user_id ? null : $ticket->attendee_email,
                            'event_id' => $event->id,
                            'payment_id' => $payment?->id,
                            'original_amount' => $amount,
                            'refund_amount' => $due,
                            'approved_amount' => $due,
                            'refund_percentage' => round($due / $amount * 100, 2),
                            'requested_amount' => $due,
                            'currency' => $ticket->order?->currency ?? 'NGN',
                            'reason' => RefundReasonEnum::EVENT_CANCELLED->value,
                            'explanation' => $reason,
                            'refund_method' => RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value,
                            // Pre-approved: the cancellation decision
                            // (maker-checker when sales exist) is the
                            // approval. Queued below for the gateway.
                            'status' => RefundStatusEnum::APPROVED->value,
                            'approved_by' => $actor?->id,
                            'approved_at' => now(),
                            'reviewed_at' => now(),
                            'reference_number' => 'REF-'.strtoupper(Str::random(10)),
                            'expected_processing_days' => 3,
                            'idempotency_key' => $idempotencyKey,
                            ]);
                            $chunkRefundIds[] = $refund->id;
                            $chunkRefundsQueued++;
                        } catch (\Illuminate\Database\QueryException $e) {
                            // Concurrent cancellation won the
                            // idempotency/one-active-refund race:
                            // adopt its refund for dispatch instead
                            // of aborting the whole chunk.
                            $winner = RefundRequest::where('idempotency_key', $idempotencyKey)->first()
                                ?? RefundRequest::where('ticket_id', $ticket->id)
                                    ->whereIn('status', RefundStatusEnum::activeValues())
                                    ->first();
                            if (! $winner) {
                                throw $e;
                            }
                            $chunkRefundIds[] = $winner->id;
                        }
                        $topUpQueued = true;
                    } elseif ($active
                        && ($active->status?->value ?? (string) $active->status) === RefundStatusEnum::APPROVED->value
                        && ($active->reason?->value ?? (string) $active->reason) === RefundReasonEnum::EVENT_CANCELLED->value) {
                        // Resume after a crash between refund
                        // creation and job dispatch: re-dispatch
                        // (ProcessRefundJob claims conditionally).
                        $chunkRefundIds[] = $active->id;
                        $topUpQueued = true;
                    }
                }

                if ($ticket->status !== 'void') {
                    // Conditional void: only count (and only
                    // overwrite) a ticket still in a live state.
                    $attrs = ['status' => 'void', 'updated_at' => now()];
                    if ($hasRefundStatus && $amount > 0 && $orderPaid) {
                        $attrs['refund_status'] = 'pending';
                    }
                    $chunkVoided += DB::table('tickets')
                        ->where('id', $ticket->id)
                        ->whereIn('status', ['valid', 'checked_in'])
                        ->update($attrs);
                } elseif ($topUpQueued && $hasRefundStatus) {
                    DB::table('tickets')
                        ->where('id', $ticket->id)
                        ->where('status', 'void')
                        ->where(function ($q) {
                            $q->whereNull('refund_status')
                                ->orWhere('refund_status', '!=', 'pending');
                        })
                        ->update(['refund_status' => 'pending', 'updated_at' => now()]);
                }

                if ($ticket->user_id) {
                    $chunkAttendeeUserIds[(string) $ticket->user_id] = true;
                }
            }

            $voided += $chunkVoided;
            $refundsQueued += $chunkRefundsQueued;
            $refundIds = array_merge($refundIds, $chunkRefundIds);
            foreach (array_keys($chunkAttendeeUserIds) as $uid) {
                $attendeeUserIds[$uid] = true;
            }
            if ($tickets->count() < 100) {
                break;
            }
            }
        }

        $result = [
            'tickets_voided' => $voided,
            'refunds_queued' => $refundsQueued,
            'refund_ids' => $refundIds,
            'attendee_user_ids' => array_keys($attendeeUserIds),
        ];

        // Dispatch each refund once (two sweeps may adopt the
        // same approved refund). afterCommit runs immediately in
        // autocommit and still defers if a legacy caller wrapped
        // this in a transaction.
        $refundIds = array_values(array_unique($result['refund_ids']));
        DB::afterCommit(function () use ($refundIds) {
            foreach ($refundIds as $refundId) {
                try {
                    ProcessRefundJob::dispatch($refundId);
                } catch (\Throwable $e) {
                    Log::error('EventCancellationService: refund dispatch failed', [
                        'refund_id' => $refundId, 'error' => $e->getMessage(),
                    ]);
                }
            }
        });

        $notified = $this->notify($event, $reason, $result['attendee_user_ids']);

        $this->auditLogService->log('event_cancelled', 'event', $event->id, [
            'reason' => $reason,
            'tickets_voided' => $result['tickets_voided'],
            'refunds_queued' => $result['refunds_queued'],
            'attendees_notified' => $notified,
        ], $actor?->id);

        return [
            'tickets_voided' => $result['tickets_voided'],
            'refunds_queued' => $result['refunds_queued'],
            'attendees_notified' => $notified,
        ];
    }

    /**
     * Record a top-up remainder on an active refund, conditional
     * on admin_notes still holding the value we read (a
     * concurrent note/marker is never overwritten or duplicated).
     */
    private function markTopUpDue(RefundRequest $active, float $due): void
    {
        $marker = 'event_cancelled_topup_due='.number_format($due, 2, '.', '');
        if (str_contains((string) $active->admin_notes, 'event_cancelled_topup_due=')) {
            return;
        }
        $query = DB::table('refund_requests')->where('id', $active->id);
        if ($active->admin_notes === null) {
            $query->whereNull('admin_notes');
        } else {
            $query->where('admin_notes', $active->admin_notes);
        }
        $query->update([
            'admin_notes' => trim(((string) $active->admin_notes).' '.$marker),
            'updated_at' => now(),
        ]);
    }

    private function notify(Event $event, string $reason, array $attendeeUserIds): int
    {
        $inbox = app(InboxNotificationService::class);
        $count = 0;

        foreach ($attendeeUserIds as $userId) {
            $row = $inbox->notify(
                $userId,
                'event_cancelled',
                'Event cancelled: '.$event->title,
                'This event was cancelled. Paid tickets are being refunded automatically. Reason: '.$reason,
                ['event_id' => (string) $event->id],
                'event-cancelled:'.$event->id.':'.$userId,
            );
            if ($row) {
                $count++;
            }
        }

        $organizerUserId = $event->organizer?->user_id ?? $event->user_id;
        if ($organizerUserId) {
            $inbox->notify(
                (string) $organizerUserId,
                'event_cancelled_by_admin',
                'Your event was cancelled: '.$event->title,
                'An administrator cancelled this event. Reason: '.$reason,
                ['event_id' => (string) $event->id],
                'event-cancelled-admin:'.$event->id.':'.$organizerUserId,
            );
        }

        return $count;
    }

    /** Mirrors RefundService::amountPaidForTicket. */
    private function amountPaidForTicket(Ticket $ticket): float
    {
        $order = $ticket->order;
        $item = $order?->items?->firstWhere('ticket_tier_id', $ticket->ticket_tier_id)
            ?? $order?->items?->first();

        if ($item && (float) $item->unit_price > 0) {
            $unit = (float) $item->unit_price;
            $subtotal = (float) ($order->subtotal ?? 0);
            if ($subtotal > 0 && (float) $order->total_amount > 0) {
                $unit = $unit * ((float) $order->total_amount / $subtotal);
            }

            return round($unit, 2);
        }

        if ($order && (float) $order->total_amount > 0) {
            $ticketCount = max(1, (int) ($order->tickets_count ?? $order->tickets()->count()));

            return round((float) $order->total_amount / $ticketCount, 2);
        }

        return 0.0;
    }
}
