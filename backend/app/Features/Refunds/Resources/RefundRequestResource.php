<?php

namespace App\Features\Refunds\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

/**
 * The refund API contract. Amounts are decimal strings (decimal:2
 * casts), nullable fields are JSON null, ids are strings except
 * eventId which is numeric (events PK is bigint). The TypeScript
 * RefundRequest interface mirrors this shape exactly.
 */
class RefundRequestResource extends JsonResource
{
    public function toArray($request)
    {
        return [
            'refundRequestId' => $this->id,
            'ticketId' => $this->ticket_id !== null ? (string) $this->ticket_id : null,
            'orderId' => $this->order_id !== null ? (string) $this->order_id : null,
            'userId' => $this->user_id,
            'guestEmail' => $this->guest_email,
            'eventId' => $this->event_id !== null ? (int) $this->event_id : null,
            'refundPolicyId' => $this->refund_policy_id,
            'paymentId' => $this->payment_id !== null ? (string) $this->payment_id : null,
            'status' => $this->status?->value,
            'statusLabel' => $this->status_label,
            'originalAmount' => $this->original_amount,
            'refundAmount' => $this->refund_amount,
            'requestedAmount' => $this->requested_amount,
            'approvedAmount' => $this->approved_amount,
            'refundPercentage' => $this->refund_percentage,
            'currency' => $this->currency ?? 'NGN',
            'formattedAmount' => $this->formatted_amount,
            'formattedRefundAmount' => $this->formatted_refund_amount,
            'refundMethod' => $this->refund_method?->value,
            'reason' => $this->reason?->value,
            'explanation' => $this->explanation,
            'expectedProcessingDays' => $this->expected_processing_days !== null
                ? (int) $this->expected_processing_days : null,
            'referenceNumber' => $this->reference_number,
            'adminNotes' => $this->admin_notes,
            'rejectionReason' => $this->rejection_reason,
            'approvedBy' => $this->approved_by,
            'reviewedBy' => $this->reviewed_by,
            'reviewedAt' => $this->reviewed_at?->toIso8601String(),
            'approvedAt' => $this->approved_at?->toIso8601String(),
            'processingStartedAt' => $this->processing_started_at?->toIso8601String(),
            'completedAt' => $this->completed_at?->toIso8601String(),
            'paymentGatewayRefundId' => $this->payment_gateway_refund_id,
            'appealCount' => (int) $this->appeal_count,
            'lastAppealAt' => $this->last_appeal_at?->toIso8601String(),
            'isEligibleForAppeal' => $this->is_eligible_for_appeal,
            'appealDeadline' => $this->status?->value === 'rejected'
                ? $this->appealDeadline()?->toIso8601String() : null,
            'policySnapshot' => $this->policy_snapshot,
            'appeals' => $this->whenLoaded('appeals', fn () => $this->appeals->map(fn ($appeal) => [
                'id' => $appeal->id,
                'refundRequestId' => $appeal->refund_request_id,
                'userId' => $appeal->user_id,
                'appealReason' => $appeal->appeal_reason,
                'status' => $appeal->status?->value,
                'reviewedBy' => $appeal->reviewed_by,
                'reviewNotes' => $appeal->review_notes,
                'reviewedAt' => $appeal->reviewed_at?->toIso8601String(),
                'createdAt' => $appeal->created_at?->toIso8601String(),
                'updatedAt' => $appeal->updated_at?->toIso8601String(),
            ])->values()),
            'ticket' => $this->whenLoaded('ticket', fn () => $this->ticket ? [
                'id' => (string) $this->ticket->id,
                'status' => $this->ticket->status,
                'event' => $this->ticket->relationLoaded('event') && $this->ticket->event ? [
                    'id' => (int) $this->ticket->event->id,
                    'title' => $this->ticket->event->title,
                ] : null,
            ] : null),
            'user' => $this->whenLoaded('user', fn () => $this->user ? [
                'id' => $this->user->id,
                'name' => $this->user->name,
                'email' => $this->user->email,
            ] : null),
            'event' => $this->whenLoaded('event', fn () => $this->event ? [
                'id' => (int) $this->event->id,
                'title' => $this->event->title,
                'startDatetime' => $this->event->start_datetime?->toISO8601String(),
            ] : null),
            'createdAt' => $this->created_at?->toIso8601String(),
            'updatedAt' => $this->updated_at?->toIso8601String(),
        ];
    }
}
