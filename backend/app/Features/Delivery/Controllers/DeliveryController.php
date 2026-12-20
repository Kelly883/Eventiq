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

        $latest = $deliveryEvents->first();
        $fraudHeld = $ticket->fraudHeld();

        return response()->json([
            'data' => [
                'ticket_id' => $ticket->id,
                'ticketId' => $ticket->id,
                'ticket_reference' => $ticket->ticket_id,
                'status' => $ticket->status,
                'display_status' => $ticket->displayStatus(),
                'fraud_held' => $fraudHeld,
                // PRD step 149 flat delivery fields (latest attempt).
                'delivery_status' => $latest?->status ?? 'pending',
                'delivery_method' => $latest?->channel,
                'deliveryMethod' => $latest?->channel,
                'recipient_email' => self::maskRecipient($latest?->channel === 'email' ? $latest->recipient : $ticket->attendee_email),
                'recipient_phone' => $latest?->channel === 'sms' ? self::maskRecipient($latest->recipient) : null,
                'delivery_timestamp' => $latest?->delivered_at?->toDateTimeString(),
                'viewed_timestamp' => null,
                'attempt_count' => $latest?->attempt_count ?? 0,
                'max_attempts' => $latest?->max_attempts ?? 3,
                'error_message' => $latest?->error_message,
                'next_retry_at' => $latest?->next_retry_at?->toDateTimeString(),
                // QR withheld server-side while fraud-held.
                'qr_code_data' => $fraudHeld ? null : $ticket->qr_code_data,
                'qrCodeData' => $fraudHeld ? null : $ticket->qr_code_data,
                'ticket_pdf_url' => null,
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
        // PRD step 149: method/recipient optional (defaults to the
        // owner's email) — the frontend resend call sends no body.
        // Canonical channel/recipient and PRD aliases both accepted.
        $request->validate([
            'channel' => ['nullable', 'in:email,sms,dashboard'],
            'deliveryMethod' => ['nullable', 'in:email,sms,dashboard'],
            'delivery_method' => ['nullable', 'in:email,sms,dashboard'],
            'recipient' => ['nullable', 'string', 'max:255'],
            'recipientEmail' => ['nullable', 'string', 'max:255'],
            'recipientPhone' => ['nullable', 'string', 'max:32'],
        ]);
        $channel = $request->input('channel')
            ?? $request->input('deliveryMethod')
            ?? $request->input('delivery_method')
            ?? 'email';
        $recipient = $request->input('recipient')
            ?? ($channel === 'sms' ? $request->input('recipientPhone') : $request->input('recipientEmail'));

        $ticket = Ticket::resolveByCode($ticketId, ['order', 'user']);

        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        $this->authorize('update', $ticket);

        $result = app(TicketResendService::class)->resend(
            $ticket,
            $channel,
            $recipient,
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
                'ticket_id' => $ticket->id,
                'ticketId' => $ticket->id,
                'delivery_event_id' => $event->id,
                'status' => $event->status,
                'channel' => $event->channel,
                'deliveryMethod' => $event->channel,
                'attempt_count' => $event->attempt_count,
                'next_retry_at' => $event->next_retry_at?->toDateTimeString(),
                'nextRetryAt' => $event->next_retry_at?->toDateTimeString(),
            ],
        ]);
    }

    /** PRD 286: raw email/phone never leaves the API (owner or admin). */
    public static function maskRecipient(?string $value): ?string
    {
        if ($value === null || $value === '') {
            return $value;
        }
        if (str_contains($value, '@')) {
            [$name, $domain] = explode('@', $value, 2);
            return substr($name, 0, 2).'•••@'.$domain;
        }
        return strlen($value) > 4 ? '•••'.substr($value, -4) : '•••';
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
            'recipient' => self::maskRecipient($d->recipient),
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
