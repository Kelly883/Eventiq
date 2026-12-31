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
        // #69: claim the event in a short transaction, then process
        // tickets in chunks of 100, each its own transaction
        // with payments/refunds preloaded per chunk — no single
        // transaction loads/locks every ticket. (When invoked via
        // maker-checker approval the chunks nest as savepoints in
        // that transaction; preloads still remove per-ticket queries.
        // Per-ticket idempotency keys unchanged, so a re-run after a
        // mid-loop failure safely finishes the remainder.)
        $event = DB::transaction(function () use ($event, $reason, $actor, $approvalExecuted) {
            $event = Event::whereKey($event->id)->lockForUpdate()->firstOrFail();
            // Audit #102: re-check paid sales under the event lock.
            // The controller's hasPaidSales check runs unlocked, so
            // a first paid sale landing between it and here must
            // not be refunded under single-admin authority.
            if (! $approvalExecuted && $this->hasPaidSales($event)) {
                throw new EventCancellationRequiresApprovalException(
                    'Cancelling an event with paid sales requires second admin approval.'
                );
            }
            if ($event->status !== 'cancelled') {
                $event->forceFill([
                    'status' => 'cancelled',
                    'moderated_by' => $actor?->id,
                    'moderated_at' => now(),
                    'moderation_reason' => $reason,
                ])->save();
            }

            return $event;
        });

        $voided = 0;
        $refundsQueued = 0;
        $refundIds = [];
        $attendeeUserIds = [];
        $gatewayOnlyAllocated = [];
        $processedIds = [];

        while (true) {
            $chunk = DB::transaction(function () use (
                $event, $reason, $actor, $processedIds, &$gatewayOnlyAllocated
            ) {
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
                // Exclude already-processed tickets: void tickets with
                // a completed refund stay eligible-looking after their
                // top-up is queued, so eligibility alone cannot page.
                ->when($processedIds !== [], fn ($q) => $q->whereNotIn('id', $processedIds))
                ->with(['order.items', 'order' => fn ($q) => $q->withCount('tickets')])
                ->orderBy('created_at')->orderBy('id')
                ->limit(100)
                ->lockForUpdate()
                ->get();

            if ($tickets->isEmpty()) {
                return null;
            }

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
                ->lockForUpdate()
                ->get()->groupBy('ticket_id');
            $completedByOrder = RefundRequest::whereIn('order_id', $orderIds)
                ->where('status', RefundStatusEnum::COMPLETED->value)
                ->groupBy('order_id')
                ->selectRaw('order_id, COALESCE(SUM(COALESCE(approved_amount, refund_amount, requested_amount, 0)),0) as total')
                ->pluck('total', 'order_id');

            $voided = 0;
            $refundsQueued = 0;
            $refundIds = [];
            $attendeeUserIds = [];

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
                        $active->forceFill([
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
                        ])->save();
                        $refundIds[] = $active->id;
                        $refundsQueued++;
                        $topUpQueued = true;
                    } elseif ($due > 0.005 && $active) {
                        // Approved/processing/failed: a second active
                        // refund would violate the one-active index
                        // and its gateway intent may already exist.
                        // Record the remainder due; ProcessRefundJob
                        // queues it as a top-up when this refund
                        // completes.
                        $marker = 'event_cancelled_topup_due=' . number_format($due, 2, '.', '');
                        if (! str_contains((string) $active->admin_notes, 'event_cancelled_topup_due=')) {
                            $active->forceFill([
                                'admin_notes' => trim(((string) $active->admin_notes) . ' ' . $marker),
                            ])->save();
                        }
                        $topUpQueued = true;
                    } elseif ($due > 0.005) {
                        $isTopUp = $completedForTicket > 0 || $gatewayForTicket > 0;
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
                            'idempotency_key' => 'event-cancel:'.$event->id.':'.$ticket->id
                                .($isTopUp ? ':topup:'.number_format($completedForTicket + $gatewayForTicket, 2, '.', '') : ''),
                        ]);
                        $refundIds[] = $refund->id;
                        $refundsQueued++;
                        $topUpQueued = true;
                    }
                }

                if ($ticket->status !== 'void') {
                    $attrs = ['status' => 'void'];
                    if (Schema::hasColumn('tickets', 'refund_status')) {
                        $attrs['refund_status'] = $amount > 0 && $orderPaid ? 'pending' : $ticket->refund_status;
                    }
                    $ticket->forceFill($attrs)->save();
                    $voided++;
                } elseif ($topUpQueued && Schema::hasColumn('tickets', 'refund_status')) {
                    $ticket->forceFill(['refund_status' => 'pending'])->save();
                }

                if ($ticket->user_id) {
                    $attendeeUserIds[(string) $ticket->user_id] = true;
                }
            }

            return [
                'tickets_voided' => $voided,
                'refunds_queued' => $refundsQueued,
                'refund_ids' => $refundIds,
                'attendee_user_ids' => array_keys($attendeeUserIds),
                'processed_ids' => $tickets->pluck('id')->all(),
                'count' => $tickets->count(),
            ];
            });

            if ($chunk === null) {
                break;
            }
            $voided += $chunk['tickets_voided'];
            $refundsQueued += $chunk['refunds_queued'];
            $refundIds = array_merge($refundIds, $chunk['refund_ids']);
            foreach ($chunk['attendee_user_ids'] as $uid) {
                $attendeeUserIds[$uid] = true;
            }
            $processedIds = array_merge($processedIds, $chunk['processed_ids']);
            if ($chunk['count'] < 100) {
                break;
            }
        }

        $result = [
            'tickets_voided' => $voided,
            'refunds_queued' => $refundsQueued,
            'refund_ids' => $refundIds,
            'attendee_user_ids' => array_keys($attendeeUserIds),
        ];

        // Queue gateway refunds only after the outermost
        // transaction commits (approval execution wraps this in
        // its own transaction; a sync-queue job must not call the
        // gateway before the approval itself is durable).
        $refundIds = $result['refund_ids'];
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
