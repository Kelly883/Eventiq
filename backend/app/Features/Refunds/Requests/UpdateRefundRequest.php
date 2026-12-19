<?php

namespace App\Features\Refunds\Requests;

use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Foundation\Http\FormRequest;

class UpdateRefundRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user()?->hasRole('admin') ?? false;
    }

    public function rules(): array
    {
        return [
            'approved_amount' => ['nullable', 'numeric', 'decimal:0,2', 'gt:0'],
            'admin_notes' => ['nullable', 'string', 'max:1000'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator) {
            $amount = $this->input('approved_amount');
            if ($amount === null) {
                return;
            }
            $refund = RefundRequest::find($this->route('id'));
            if ($refund && (float) $amount > (float) $refund->refund_amount) {
                $validator->errors()->add(
                    'approved_amount',
                    'Approved amount cannot exceed the refund amount (' . $refund->refund_amount . ').'
                );
            }
        });
    }
}
