<?php

namespace App\Features\Delivery\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Delivery\Services\TicketResendService;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;

class DeliveryController extends Controller
{
    /**
     * GET /api/tickets/{ticketId}/delivery-status
     * ticketId may be the UUID or the human TCK- code (any case);
     * anything else is a 404, never a Postgres cast 500.
     */
    public function status(Request $request, string $ticketId)
    {
        $ticket = Ticket::resolveByCode($ticketId);

        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        $this->authorize('view', $ticket);

        $deliveryEvents = DeliveryEvent::where('ticket_id', $ticket->id)
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->paginate(20);

        return response()->json([
            'data' => [
                'ticket_id' => $ticket->id,
                'ticket_reference' => $ticket->ticket_id,
                'status' => $ticket->status,
                'display_status' => $ticket->displayStatus(),
                'fraud_held' => $ticket->fraudHeld(),
                'delivery_history' => $deliveryEvents->map(fn (DeliveryEvent $d) => self::present($d)),
                'pagination' => [
                    'current_page' => $deliveryEvents->currentPage(),
                    'last_page' => $deliveryEvents->lastPage(),
                    'per_page' => $deliveryEvents->perPage(),
                    'total' => $deliveryEvents->total(),
                ],
            ],
        ]);
    }

    /**
     * POST /api/tickets/{ticketId}/resend-delivery
     * Canonical guarded resend (see TicketResendService): writes a
     * pending DeliveryEvent and dispatches the delivery job.
     */
    public function resend(Request $request, string $ticketId)
    {
        $request->validate([
            'channel' => ['required', 'in:email,sms,dashboard'],
            'recipient' => ['required', 'string', 'max:255'],
        ]);

        $ticket = Ticket::resolveByCode($ticketId, ['order', 'user']);

        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        $this->authorize('update', $ticket);

        $result = app(TicketResendService::class)->resend(
            $ticket,
            $request->input('channel'),
            $request->input('recipient'),
            $request->user()
        );

        if (! $result['ok']) {
            return response()->json([
                'message' => $result['message'],
                'reason' => $result['reason'],
            ], $result['http']);
        }

        $event = $result['event'];

        return response()->json([
            'data' => [
                'message' => $result['message'],
                'delivery_event_id' => $event->id,
                'status' => $event->status,
                'channel' => $event->channel,
                'next_retry_at' => $event->next_retry_at?->toDateTimeString(),
            ],
        ]);
    }

    public static function present(DeliveryEvent $d): array
    {
        return [
            'id' => $d->id,
            'ticket_id' => $d->ticket_id,
            'ticket_reference' => $d->ticket_reference,
            'user_id' => $d->user_id,
            'event_id' => $d->event_id,
            'order_id' => $d->order_id,
            'channel' => $d->channel,
            'status' => $d->status,
            'recipient' => $d->recipient,
            'subject' => $d->subject,
            'attempt_count' => $d->attempt_count,
            'max_attempts' => $d->max_attempts,
            'error_message' => $d->error_message,
            'last_attempt_at' => $d->last_attempt_at?->toDateTimeString(),
            'delivered_at' => $d->delivered_at?->toDateTimeString(),
            'next_retry_at' => $d->next_retry_at?->toDateTimeString(),
            'created_at' => $d->created_at?->toDateTimeString(),
            'updated_at' => $d->updated_at?->toDateTimeString(),
        ];
    }
}
