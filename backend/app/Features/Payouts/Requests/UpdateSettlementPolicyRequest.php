<?php

namespace App\Features\Payouts\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class UpdateSettlementPolicyRequest extends FormRequest
{
    public function authorize()
    {
        return $this->user()?->hasRole('admin') || $this->user()?->hasRole('super-admin');
    }

    public function rules()
    {
        $creating = $this->isMethod('POST');

        return [
            'organizer_tier' => [$creating ? 'sometimes' : 'sometimes', 'string', 'max:50'],
            'organizer_id' => ['sometimes', 'nullable', 'integer', 'exists:organizers,id'],
            'platform_commission_percentage' => [$creating ? 'required' : 'sometimes', 'numeric', 'min:0', 'max:100'],
            'processing_fee_percentage' => ['sometimes', 'numeric', 'min:0', 'max:100'],
            'payout_frequency' => ['sometimes', Rule::in(['daily', 'weekly', 'biweekly', 'monthly', 'on_demand'])],
            'minimum_payout_threshold' => ['sometimes', 'numeric', 'min:0'],
            'payout_hold_days' => ['sometimes', 'integer', 'min:0', 'max:365'],
            'requires_approval' => ['sometimes', 'boolean'],
            'auto_approve_threshold' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'max_retries' => ['sometimes', 'integer', 'min:0', 'max:10'],
            'retry_backoff_multiplier' => ['sometimes', 'numeric', 'min:1', 'max:10'],
            'tax_withholding_percentage' => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:100'],
            'allowed_payout_methods' => ['sometimes', 'nullable', 'array'],
            'allowed_payout_methods.*' => ['string', Rule::in(['bank_transfer', 'paystack', 'flutterwave'])],
            'is_active' => ['sometimes', 'boolean'],
        ];
    }
}
