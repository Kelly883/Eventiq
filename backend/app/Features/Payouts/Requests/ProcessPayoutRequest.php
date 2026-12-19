<?php

namespace App\Features\Payouts\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class ProcessPayoutRequest extends FormRequest
{
    public function authorize()
    {
        return $this->user()?->isAdmin() ?? false;
    }

    public function rules()
    {
        return [
            'gateway' => ['sometimes', 'nullable', Rule::in(['paystack', 'flutterwave'])],
            'notes' => ['sometimes', 'nullable', 'string', 'max:1000'],
            // Superadmin fraud override; reason is mandatory with it
            // (enforced in the controller).
            'fraud_override_reason' => ['sometimes', 'nullable', 'string', 'min:10', 'max:1000'],
        ];
    }
}
