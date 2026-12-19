<?php

namespace App\Features\Pricing\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StorePricingWindowRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }


    /**
     * Normalize ISO8601 inputs with offsets (e.g. 2026-12-18T13:00:00+01:00)
     * to the app timezone before validation/storage, so after_or_equal:now,
     * overlap comparisons and the stored naive datetime all refer to the
     * same instant the organizer meant.
     */
    protected function prepareForValidation(): void
    {
        $normalized = [];
        foreach (['start_date_time', 'end_date_time'] as $field) {
            $value = $this->input($field);
            if (is_string($value) && $value !== '') {
                try {
                    $normalized[$field] = \Carbon\Carbon::parse($value)
                        ->setTimezone(config('app.timezone', 'UTC'))
                        ->format('Y-m-d H:i:s');
                } catch (\Throwable) {
                    // Leave untouched; the date rule will reject it.
                }
            }
        }
        if ($normalized !== []) {
            $this->merge($normalized);
        }
    }

    public function rules(): array
    {
        $eventId = $this->route('eventId') ?? $this->route('event_id') ?? $this->route('event');

        $rules = [
            'window_name' => 'required|string|max:100',
            'ticket_category_id' => [
                'required',
                'integer',
                'exists:ticket_tiers,id',
                Rule::exists('ticket_tiers', 'id')->where(function ($q) use ($eventId) {
                    $q->where('event_id', $eventId);
                }),
            ],
            'start_date_time' => ['required', 'date', 'after_or_equal:now'],
            'end_date_time' => ['required', 'date', 'after:start_date_time'],
            'price' => ['required', 'numeric', 'decimal:0,2', 'gt:0', 'max:99999999.99'],
            'quantity_limit' => ['nullable', 'integer', 'min:1'],
            'is_active' => ['nullable', 'boolean'],
            'priority' => ['nullable', 'integer', 'min:0'],
        ];

        return $rules;
    }

    public function messages(): array
    {
        return [
            'ticket_category_id.required' => 'The ticket category (ticket tier) is required.',
            'ticket_category_id.exists' => 'The selected ticket tier does not exist or does not belong to this event.',
            'end_date_time.after' => 'The window end date must be after the start date.',
        ];
    }
}

