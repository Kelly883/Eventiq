<?php

namespace App\Features\Payouts\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class SettlementPolicyResource extends JsonResource
{
    public function toArray($request)
    {
        return [
            'id' => $this->id,
            'organizerTier' => $this->organizer_tier,
            'organizerId' => $this->organizer_id,
            'platformCommissionPercentage' => (float) $this->platform_commission_percentage,
            'processingFeePercentage' => (float) $this->processing_fee_percentage,
            'payoutFrequency' => $this->payout_frequency,
            'payoutFrequencyLabel' => $this->getFrequencyLabel(),
            'minimumPayoutThreshold' => (float) $this->minimum_payout_threshold,
            'payoutHoldDays' => $this->payout_hold_days,
            'requiresApproval' => (bool) $this->requires_approval,
            'autoApproveThreshold' => $this->auto_approve_threshold !== null
                ? (float) $this->auto_approve_threshold : null,
            'maxRetries' => $this->max_retries,
            'retryBackoffMultiplier' => (float) $this->retry_backoff_multiplier,
            'taxWithholdingPercentage' => $this->tax_withholding_percentage !== null
                ? (float) $this->tax_withholding_percentage : null,
            'allowedPayoutMethods' => $this->allowed_payout_methods,
            'isActive' => (bool) $this->is_active,
            'createdAt' => $this->created_at?->toISO8601String(),
            'updatedAt' => $this->updated_at?->toISO8601String(),
        ];
    }
}
