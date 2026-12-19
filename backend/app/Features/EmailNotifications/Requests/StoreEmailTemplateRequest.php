<?php

namespace App\Features\EmailNotifications\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreEmailTemplateRequest extends FormRequest
{
    public function authorize(): bool
    {
        // Defence in depth; route role:admin + controller policy are primary.
        return $this->user()?->isAdmin() ?? false;
    }

    protected function prepareForValidation(): void
    {
        $merge = [];
        // Frontend aliases: key -> type, content -> mjml_body/html_body,
        // isActive -> is_active, fromName/fromEmail -> snake_case.
        if (! $this->has('type') && $this->has('key')) {
            $merge['type'] = $this->input('key');
        }
        if ($this->has('content') && ! $this->has('mjml_body') && ! $this->has('html_body')) {
            $content = $this->input('content');
            $merge[is_string($content) && preg_match('/<\s*mj(ml|-)/i', $content) ? 'mjml_body' : 'html_body'] = $content;
        }
        if (! $this->has('is_active') && $this->has('isActive')) {
            $merge['is_active'] = $this->input('isActive');
        }
        if (! $this->has('from_name') && $this->has('fromName')) {
            $merge['from_name'] = $this->input('fromName');
        }
        if (! $this->has('from_email') && $this->has('fromEmail')) {
            $merge['from_email'] = $this->input('fromEmail');
        }
        if ($merge) {
            $this->merge($merge);
        }
    }

    public function rules(): array
    {
        $noCrlf = ['not_regex:/[\r\n]/'];

        return [
            'name' => ['required', 'string', 'max:255', ...$noCrlf],
            'type' => ['required', 'string', 'max:50', 'regex:/^[a-z0-9_]+$/'],
            'subject' => ['required', 'string', 'max:255', ...$noCrlf],
            'from_name' => ['sometimes', 'nullable', 'string', 'max:255', ...$noCrlf],
            'from_email' => ['sometimes', 'nullable', 'email', 'max:255', ...$noCrlf],
            'html_body' => ['sometimes', 'nullable', 'string', 'max:500000'],
            'mjml_body' => ['sometimes', 'nullable', 'string', 'max:500000'],
            'content' => ['sometimes', 'nullable', 'string', 'max:500000'],
            'variables' => ['sometimes', 'nullable', 'array', 'max:100'],
            'variables.*' => ['string', 'max:100', 'regex:/^[A-Za-z_][A-Za-z0-9_.]*$/'],
            'is_active' => ['sometimes', 'boolean'],
            'category' => ['sometimes', 'nullable', 'string', 'max:100'],
            'description' => ['sometimes', 'nullable', 'string', 'max:1000'],
        ];
    }
}
