<?php

namespace App\Features\Payouts\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class PayoutCalculationResource extends JsonResource
{
    public function toArray($request)
    {
        $details = $this->calculation_details ?? [];

        return [
            'id' => $this->id,
            'payoutId' => $this->payout_id,
            'organizerId' => $this->organizer_id,
            'settlementPeriodStartDate' => $this->settlement_period_start_date?->toISO8601String(),
            'settlementPeriodEndDate' => $this->settlement_period_end_date?->toISO8601String(),
            'eventIds' => $this->event_ids ?? [],
            'orderIds' => $this->order_ids ?? [],
            'refundRequestIds' => $this->refund_request_ids ?? [],
            'totalOrderCount' => $this->total_order_count,
            'totalTicketsSold' => $this->total_tickets_sold,
            'totalRefundsProcessed' => $this->total_refunds_processed,
            'grossRevenue' => isset($details['gross_revenue']) ? (float) $details['gross_revenue'] : null,
            'refundsDeducted' => isset($details['refunds_deducted']) ? (float) $details['refunds_deducted'] : null,
            'netRevenue' => isset($details['net_revenue']) ? (float) $details['net_revenue'] : null,
            'platformCommissionAmount' => isset($details['platform_commission_amount'])
                ? (float) $details['platform_commission_amount'] : null,
            'processingFeeAmount' => isset($details['processing_fee_amount'])
                ? (float) $details['processing_fee_amount'] : null,
            'taxWithholdingAmount' => isset($details['tax_withholding_amount'])
                ? (float) $details['tax_withholding_amount'] : null,
            'payoutAmount' => isset($details['payout_amount']) ? (float) $details['payout_amount'] : null,
            'currency' => $details['currency'] ?? null,
            'calculationDetails' => $details,
            'calculatedAt' => $this->calculated_at?->toISO8601String(),
            'calculatedBy' => $this->calculated_by,
            'supersedesId' => $this->supersedes_id,
            'isCurrent' => (bool) $this->is_current,
            'items' => $this->whenLoaded('items', fn () => $this->items->map(fn ($item) => [
                'id' => $item->id,
                'eventId' => $item->event_id,
                'orderId' => $item->order_id,
                'refundRequestId' => $item->refund_request_id,
                'grossAmount' => (float) $item->gross_amount,
                'commissionAmount' => (float) $item->commission_amount,
                'processingFeeAmount' => (float) $item->processing_fee_amount,
                'taxWithholdingAmount' => (float) $item->tax_withholding_amount,
                'netAmount' => (float) $item->net_amount,
                'itemDetails' => $item->item_details,
            ])->all()),
            'createdAt' => $this->created_at?->toISO8601String(),
            'updatedAt' => $this->updated_at?->toISO8601String(),
        ];
    }
}
