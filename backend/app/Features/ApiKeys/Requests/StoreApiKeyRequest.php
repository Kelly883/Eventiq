<?php

namespace App\Features\ApiKeys\Requests;

use App\Features\ApiKeys\Enums\ApiKeyScope;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreApiKeyRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user()?->organizer !== null;
    }

    protected function prepareForValidation(): void
    {
        // PRD step 161 names the field expiresAt; canonical is expires_at.
        if (! $this->has('expires_at') && $this->has('expiresAt')) {
            $this->merge(['expires_at' => $this->input('expiresAt')]);
        }
    }

    public function rules(): array
    {
        return [
            'name' => ['required', 'string', 'max:255'],
            'scopes' => ['required', 'array', 'min:1'],
            'scopes.*' => [
                'string',
                Rule::in(ApiKeyScope::availableValues()),
            ],
            'expires_at' => ['nullable', 'date', 'after:now',
                'before_or_equal:'.now()->addDays(\App\Models\ApiKey::MAX_EXPIRY_DAYS)->toDateTimeString()],
        ];
    }

    public function messages(): array
    {
        return [
            'scopes.*.in' => 'The scope [:input] cannot be granted. The API is read-only today; write scopes are reserved for a future mutation surface.',
        ];
    }
}
