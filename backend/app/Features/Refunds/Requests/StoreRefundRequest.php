<?php

namespace App\Features\Refunds\Requests;

use App\Features\Refunds\Enums\RefundMethodEnum;
use App\Features\Refunds\Enums\RefundReasonEnum;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreRefundRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null;
    }

    public function rules(): array
    {
        return [
            'ticket_id' => ['required', 'string', 'uuid', 'exists:tickets,id'],
            'reason' => ['required', Rule::enum(RefundReasonEnum::class)],
            'refund_method' => ['required', Rule::enum(RefundMethodEnum::class)],
            // PRD 209: explanation is capped at 500 chars (frontend
            // mirrors this). Existing rows with longer explanations are
            // untouched — this only validates new submissions.
            'explanation' => ['nullable', 'string', 'max:500'],
            'guest_email' => ['nullable', 'email', 'max:255'],
            'guest_token' => ['nullable', 'string', 'max:512'],
            // No unique: rule — replaying a key must return the original
            // request (service-level idempotency), not a 422.
            'idempotency_key' => ['nullable', 'string', 'max:255'],
            // PRD 291: owner/amount/status are server-derived; smuggled
            // values are rejected, never silently honoured or ignored.
            'user_id' => ['prohibited'],
            'status' => ['prohibited'],
            'refund_amount' => ['prohibited'],
            'approved_amount' => ['prohibited'],
        ];
    }
}
