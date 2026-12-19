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
 * every still-valid ticket is voided, every paid ticket gets a
 * 100% refund request (reason event_cancelled, pre-approved and
 * queued for the gateway via ProcessRefundJob), and attendees +
 * organizer are notified. Idempotent per ticket: an existing
 * active/completed refund request is never duplicated.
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
     * @return array{tickets_voided:int, refunds_queued:int, attendees_notified:int}
     */
    public function cancel(Event $event, string $reason, ?User $actor): array
    {
        $result = DB::transaction(function () use ($event, $reason, $actor) {
            $event = Event::whereKey($event->id)->lockForUpdate()->firstOrFail();

            $tickets = Ticket::where('event_id', $event->id)
                ->whereIn('status', ['valid', 'checked_in'])
                ->with(['order.items'])
                ->lockForUpdate()
                ->get();

            $voided = 0;
            $refundsQueued = 0;
            $refundIds = [];
            $attendeeUserIds = [];

            foreach ($tickets as $ticket) {
                $amount = $this->amountPaidForTicket($ticket);
                $orderPaid = $ticket->order
                    && in_array($ticket->order->status, ['completed', 'paid', 'partially_refunded'], true);

                if ($amount > 0 && $orderPaid) {
                    $existing = RefundRequest::where('ticket_id', $ticket->id)
                        ->whereIn('status', array_merge(
                            RefundStatusEnum::activeValues(),
                            [RefundStatusEnum::COMPLETED->value]
                        ))
                        ->exists();
                    if (! $existing) {
                        $payment = Payment::where('order_id', $ticket->order_id)
                            ->where('status', 'success')
                            ->orderByDesc('created_at')
                            ->first();
                        $refund = RefundRequest::create([
                            'ticket_id' => $ticket->id,
                            'order_id' => $ticket->order_id,
                            'user_id' => $ticket->user_id,
                            'guest_email' => $ticket->user_id ? null : $ticket->attendee_email,
                            'event_id' => $event->id,
                            'payment_id' => $payment?->id,
                            'original_amount' => $amount,
                            'refund_amount' => $amount,
                            'approved_amount' => $amount,
                            'refund_percentage' => 100,
                            'requested_amount' => $amount,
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
                            'idempotency_key' => 'event-cancel:'.$event->id.':'.$ticket->id,
                        ]);
                        $refundIds[] = $refund->id;
                        $refundsQueued++;
                    }
                }

                $attrs = ['status' => 'void'];
                if (Schema::hasColumn('tickets', 'refund_status')) {
                    $attrs['refund_status'] = $amount > 0 && $orderPaid ? 'pending' : $ticket->refund_status;
                }
                $ticket->forceFill($attrs)->save();
                $voided++;

                if ($ticket->user_id) {
                    $attendeeUserIds[(string) $ticket->user_id] = true;
                }
            }

            $event->forceFill([
                'status' => 'cancelled',
                'moderated_by' => $actor?->id,
                'moderated_at' => now(),
                'moderation_reason' => $reason,
            ])->save();

            return [
                'tickets_voided' => $voided,
                'refunds_queued' => $refundsQueued,
                'refund_ids' => $refundIds,
                'attendee_user_ids' => array_keys($attendeeUserIds),
            ];
        });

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
            $ticketCount = max(1, $order->tickets()->count());

            return round((float) $order->total_amount / $ticketCount, 2);
        }

        return 0.0;
    }
}
