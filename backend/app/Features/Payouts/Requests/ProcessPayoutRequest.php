<?php

namespace App\Features\Payouts\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class ProcessPayoutRequest extends FormRequest
{
    public function authorize()
    {
        return $this->user()?->hasRole('admin') || $this->user()?->hasRole('super-admin');
    }

    public function rules()
    {
        return [
            'gateway' => ['sometimes', 'nullable', Rule::in(['paystack', 'flutterwave'])],
            'notes' => ['sometimes', 'nullable', 'string', 'max:1000'],
        ];
    }
}
