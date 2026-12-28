<?php

namespace App\Features\Refunds\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreRefundAppealRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null;
    }

    public function rules(): array
    {
        return [
            'reason' => ['required', 'string', 'max:1000'],
            'guest_email' => ['nullable', 'email', 'max:255'],
            'guest_token' => ['nullable', 'string', 'max:512'],
        ];
    }
}
