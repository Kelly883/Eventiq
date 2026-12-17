<?php

namespace App\Features\ApiKeys\Requests;

use App\Features\ApiKeys\Enums\WebhookEvent;
use App\Features\ApiKeys\Services\WebhookHttpClient;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreWebhookRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user()?->organizer !== null;
    }

    public function rules(): array
    {
        return [
            'url' => ['required', 'url', 'max:2048', function (string $attribute, mixed $value, \Closure $fail): void {
                $check = app(WebhookHttpClient::class)->validateUrl((string) $value);
                if (! $check['ok']) {
                    $fail($check['error']);
                }
            }],
            'description' => ['nullable', 'string', 'max:500'],
            'subscribedEvents' => ['required', 'array', 'min:1'],
            'subscribedEvents.*' => ['string', Rule::in(WebhookEvent::values())],
        ];
    }

    public function messages(): array
    {
        return [
            'subscribedEvents.required' => 'At least one subscribed event is required.',
            'subscribedEvents.*.in' => 'The event type :input is not supported.',
        ];
    }
}
