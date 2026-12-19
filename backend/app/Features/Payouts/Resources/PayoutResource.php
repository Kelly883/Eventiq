<?php

namespace App\Features\Payouts\Resources;

use App\Features\Payouts\Enums\PayoutStatus;
use Illuminate\Http\Resources\Json\JsonResource;

class PayoutResource extends JsonResource
{
    public function toArray($request)
    {
        $status = $this->status instanceof PayoutStatus ? $this->status->value : $this->status;

        return [
            'id' => $this->id,
            'organizerId' => $this->organizer_id,
            'settlementPolicyId' => $this->settlement_policy_id,
            'settlementPeriodStartDate' => $this->settlement_period_start_date?->toISO8601String(),
            'settlementPeriodEndDate' => $this->settlement_period_end_date?->toISO8601String(),
            'grossRevenue' => (float) $this->gross_revenue,
            'refundsDeducted' => (float) $this->refunds_deducted,
            'netRevenue' => (float) $this->net_revenue,
            'platformCommissionPercentage' => (float) $this->platform_commission_percentage,
            'platformCommissionAmount' => (float) $this->platform_commission_amount,
            'processingFeePercentage' => (float) $this->processing_fee_percentage,
            'processingFeeAmount' => (float) $this->processing_fee_amount,
            'taxWithholdingPercentage' => $this->tax_withholding_percentage !== null
                ? (float) $this->tax_withholding_percentage : null,
            'taxWithholdingAmount' => $this->tax_withholding_amount !== null
                ? (float) $this->tax_withholding_amount : null,
            'payoutAmount' => (float) $this->payout_amount,
            'payoutAmountFormatted' => $this->calculateNetAmount(),
            'currency' => $this->currency,
            'payoutMethod' => $this->payout_method,
            'payoutMethodDetails' => $this->payout_method_details,
            'paymentGatewayPayoutId' => $this->payment_gateway_payout_id,
            'status' => $status,
            'statusLabel' => $this->getStatusLabel(),
            'statusBadgeColor' => $this->getStatusBadgeColor(),
            'failureReason' => $this->failure_reason,
            'retryCount' => $this->retry_count,
            'nextRetryAt' => $this->next_retry_at?->toISO8601String(),
            'canRetry' => $this->canRetry(),
            'initiatedBy' => $this->initiated_by,
            'gatewayReference' => $this->gateway_reference ?? null,
            'balanceCarryApplied' => isset($this->balance_carry_applied) ? (float) $this->balance_carry_applied : 0,
            'carryForwardAmount' => isset($this->carry_forward_amount) ? (float) $this->carry_forward_amount : 0,
            'fraudOverrideBy' => $this->fraud_override_by ?? null,
            'fraudOverrideAt' => isset($this->fraud_override_at) && $this->fraud_override_at ? $this->fraud_override_at->toISO8601String() : null,
            'bankAccountLast4' => $this->relationLoaded('payoutMethod') && $this->payoutMethod
                ? $this->payoutMethod->last4() : null,
            'bankName' => $this->relationLoaded('payoutMethod') && $this->payoutMethod
                ? $this->payoutMethod->bank_name : null,
            'coolingOffUntil' => $this->relationLoaded('payoutMethod') && $this->payoutMethod?->isCoolingOff()
                ? $this->payoutMethod->payout_available_at->toISO8601String() : null,
            'eventIds' => $this->relationLoaded('calculation') && $this->calculation
                ? ($this->calculation->event_ids ?? []) : null,
            'approvedBy' => $this->approved_by,
            'approvedAt' => $this->approved_at?->toISO8601String(),
            'processingStartedAt' => $this->processing_started_at?->toISO8601String(),
            'completedAt' => $this->completed_at?->toISO8601String(),
            'cancelledAt' => $this->cancelled_at?->toISO8601String(),
            'createdAt' => $this->created_at?->toISO8601String(),
            'updatedAt' => $this->updated_at?->toISO8601String(),
            'organizer' => $this->whenLoaded('organizer', fn () => [
                'id' => $this->organizer?->id,
                'displayName' => $this->organizer?->displayName,
                'email' => $this->organizer?->email,
            ]),
            'calculation' => $this->whenLoaded('calculation', fn () => $this->calculation
                ? new PayoutCalculationResource($this->calculation) : null),
            'settlementPolicy' => $this->whenLoaded('settlementPolicy', fn () => $this->settlementPolicy
                ? new SettlementPolicyResource($this->settlementPolicy) : null),
        ];
    }
}
