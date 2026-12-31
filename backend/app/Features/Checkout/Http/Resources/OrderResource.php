<?php

namespace App\Features\Checkout\Http\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class OrderResource extends JsonResource
{
    public function toArray($request)
    {
        $total = (float) $this->total_amount;

        return [
            'id' => $this->id,
            'order_id' => $this->id,
            'status' => $this->status,
            'total_amount' => $this->total_amount,
            'currency' => $this->currency,
            'payment_gateway' => $this->payment_gateway,
            'reference' => $this->payment_intent_id,
            'price_breakdown' => [
                'subtotal' => (float) ($this->subtotal ?? $total),
                'tax' => (float) ($this->tax_amount ?? 0),
                'discount' => (float) ($this->discount_amount ?? 0),
                'total' => $total,
                'currency' => $this->currency,
            ],
            'event' => $this->whenLoaded('event', fn () => $this->event ? [
                'id' => $this->event->id,
                'title' => $this->event->title,
                'start_datetime' => $this->event->start_datetime?->toIso8601String(),
                'timezone' => $this->event->timezone ?? null,
                'venue_name' => $this->event->venue_name,
            ] : null),
            'items' => $this->whenLoaded('items', fn () => $this->items->map(fn ($item) => [
                'id' => $item->id,
                'ticket_tier_id' => $item->ticket_tier_id,
                'ticket_tier' => $item->ticketTier->name ?? null,
                'name' => $item->ticketTier->name ?? null,
                'quantity' => (int) $item->quantity,
                'unit_price' => $item->unit_price,
                'line_total' => round((float) $item->unit_price * (int) $item->quantity, 2),
            ])->values()),
            'tickets' => $this->whenLoaded('tickets', fn () => $this->tickets->map(fn ($ticket) => [
                'id' => $ticket->id,
                'ticket_id' => $ticket->ticket_id,
                'code' => $ticket->ticket_id,
                'status' => $ticket->status,
                'ticket_tier_id' => $ticket->ticket_tier_id,
                'qr_code_data' => $ticket->qrPayloadForOwner(),
                'fraud_held' => $ticket->fraudHeld(),
                'checked_in' => (bool) $ticket->checked_in,
            ])->values()),
            'ticket_count' => $this->whenLoaded('tickets', fn () => $this->tickets->count()),
            'payment' => $this->whenLoaded('payments', function () {
                $payment = $this->payments->sortByDesc('created_at')->first();

                return $payment ? [
                    'id' => $payment->id,
                    'status' => $payment->status?->value ?? (string) $payment->status,
                    'gateway' => $payment->gateway?->value ?? (string) $payment->gateway,
                    'amount' => $payment->amount,
                    'currency' => $payment->currency,
                    'reference' => $payment->gateway_reference ?? $payment->payment_intent_id,
                ] : null;
            }),
            // Medium-risk fraud review still open: tickets held until
            // an admin approves (PRD 258). Single-order resource, so
            // this lookup is one indexed query, not an N+1 list cost.
            'requires_additional_verification' => \App\Features\Fraud\Models\FraudEvent::where('order_id', $this->id)
                ->whereIn('status', array_merge(
                    \App\Features\Fraud\Models\FraudEvent::storedStatusesFor('pending'),
                    \App\Features\Fraud\Models\FraudEvent::storedStatusesFor('escalated'),
                ))->exists(),
            // PRD 270: true only when capture actually produced a
            // saved method for this order (see capture service).
            'payment_method_saved' => ! empty($this->captured_payment_method_id ?? null),
            'saved_payment_method_id' => $this->captured_payment_method_id ?? null,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ];
    }
}
