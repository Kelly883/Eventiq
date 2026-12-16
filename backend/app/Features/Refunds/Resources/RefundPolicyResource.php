<?php

namespace App\Features\Refunds\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class RefundPolicyResource extends JsonResource
{
    public function toArray($request)
    {
        return [
            'id' => $this->id,
            'eventId' => $this->event_id !== null ? (int) $this->event_id : null,
            'organizerId' => $this->organizer_id !== null ? (int) $this->organizer_id : null,
            'description' => $this->description,
            'refundWindowDays' => $this->refund_window_days !== null ? (int) $this->refund_window_days : null,
            'refundPercentageBeforeEvent' => $this->refund_percentage_before_event,
            'refundPercentageAfterEventStart' => $this->refund_percentage_after_event_start,
            'allowRefundsAfterEventStart' => (bool) $this->allow_refunds_after_event_start,
            'processingTimeBusinessDays' => $this->processing_time_business_days !== null
                ? (int) $this->processing_time_business_days : null,
            'allowedRefundMethods' => $this->allowed_refund_methods,
            'requiresApproval' => (bool) $this->requires_approval,
            'autoApproveThreshold' => $this->auto_approve_threshold,
            'maxRefundsPerUser' => $this->max_refunds_per_user !== null ? (int) $this->max_refunds_per_user : null,
            'refundReasons' => $this->refund_reasons,
            'cancellationPolicy' => $this->cancellation_policy,
            'isActive' => (bool) $this->is_active,
            'createdAt' => $this->created_at?->toIso8601String(),
            'updatedAt' => $this->updated_at?->toIso8601String(),
        ];
    }
}
