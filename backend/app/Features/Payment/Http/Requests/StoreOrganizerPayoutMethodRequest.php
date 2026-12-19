<?php

namespace App\Features\Payment\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreOrganizerPayoutMethodRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user()?->organizer !== null;
    }

    public function rules(): array
    {
        return [
            'bank_code' => ['required', 'string', 'max:20'],
            'bank_name' => ['sometimes', 'nullable', 'string', 'max:255'],
            // Nigerian NUBAN account numbers are 10 digits.
            'account_number' => ['required', 'string', 'regex:/^\d{10}$/'],
            'account_name' => ['sometimes', 'nullable', 'string', 'max:255'],
            'is_default' => ['sometimes', 'nullable', 'boolean'],
            // Re-authentication, required by the controller when this
            // changes an existing payout destination.
            'current_password' => ['sometimes', 'nullable', 'string'],
            'gateway' => ['sometimes', 'nullable', 'in:paystack,flutterwave'],
        ];
    }
}
