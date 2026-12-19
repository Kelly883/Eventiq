<?php

namespace App\Features\Payouts\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

/**
 * Manual settlement creation by an admin. Amounts are computed by
 * the controller from gross/refunds + policy percentages; callers
 * cannot set status or approval fields.
 */
class StorePayoutRequest extends FormRequest
{
    public function authorize()
    {
        return $this->user()?->isAdmin() ?? false;
    }

    public function rules()
    {
        return [
            'organizer_id' => ['required', 'integer', 'exists:organizers,id'],
            'settlement_policy_id' => ['sometimes', 'nullable', 'uuid', 'exists:settlement_policies,id'],
            'settlement_period_start_date' => ['required', 'date'],
            'settlement_period_end_date' => ['required', 'date', 'after_or_equal:settlement_period_start_date'],
            'gross_revenue' => ['required', 'numeric', 'min:0'],
            'refunds_deducted' => ['sometimes', 'numeric', 'min:0'],
            'currency' => ['sometimes', 'string', 'size:3'],
            'payout_method' => ['sometimes', Rule::in(['bank_transfer', 'paystack', 'flutterwave'])],
            'notes' => ['sometimes', 'nullable', 'string', 'max:1000'],
            // Orders this manual settlement consumes; omitted = all
            // unsettled paid orders in the period. Gross must equal
            // the consumed orders' total when any are consumed.
            'order_ids' => ['sometimes', 'nullable', 'array', 'max:1000'],
            'order_ids.*' => ['string'], 
        ];
    }
}
