<?php

namespace App\Features\Fraud\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class FraudCheckRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null;
    }

    public function rules(): array
    {
        return [
            // Real UUIDs or absent — never integers or gateway references.
            'user_id' => ['nullable', 'uuid', 'exists:users,id'],
            'order_id' => ['nullable', 'uuid', 'exists:orders,id'],
            'ticket_id' => ['nullable', 'integer'],
            'event_id' => ['nullable', 'integer'],
            'email' => ['nullable', 'email'],
            'amount' => ['required', 'numeric', 'min:0'],
            'currency' => ['nullable', 'string', 'size:3'],
            'reference' => ['required', 'string'],
            'provider' => ['required', 'in:paystack,flutterwave'],
            'ip' => ['nullable', 'ip'],
            'session_id' => ['nullable', 'string'],
            'device_id' => ['nullable', 'string'],
            'ticket_tier_id' => ['nullable', 'integer'],
            // Canonical duplicate-check key (tickets.qr_code_data);
            // qr_code remains accepted as a legacy alias.
            'qr_code_data' => ['nullable', 'string'],
            'qr_code' => ['nullable', 'string'],
            'ticket_count' => ['nullable', 'integer', 'min:1'],
        ];
    }
}
