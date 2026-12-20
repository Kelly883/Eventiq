<?php

namespace App\Features\EmailNotifications\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreEmailTemplateRequest extends FormRequest
{
    public function authorize(): bool
    {
        // Via EmailTemplatePolicy (registered in AuthServiceProvider);
        // route role:admin + controller policy remain defence in depth.
        $user = $this->user();
        if (! $user) {
            return false;
        }
        return $user->can('create', \App\Features\EmailNotifications\Models\EmailTemplate::class);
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
            // A template needs a body: HTML or MJML (content alias is
            // merged into one of these in prepareForValidation).
            'html_body' => ['required_without:mjml_body', 'nullable', 'string', 'max:500000'],
            'mjml_body' => ['required_without:html_body', 'nullable', 'string', 'max:500000'],
            'content' => ['sometimes', 'nullable', 'string', 'max:500000'],
            'variables' => ['sometimes', 'nullable', 'array', 'max:100'],
            'variables.*' => ['string', 'max:100', 'regex:/^[A-Za-z_][A-Za-z0-9_.]*$/'],
            'is_active' => ['sometimes', 'boolean'],
            'category' => ['sometimes', 'nullable', 'string', 'max:100'],
            'description' => ['sometimes', 'nullable', 'string', 'max:1000'],
        ];
    }
}
