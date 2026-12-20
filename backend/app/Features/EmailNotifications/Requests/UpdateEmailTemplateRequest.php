<?php

namespace App\Features\EmailNotifications\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class UpdateEmailTemplateRequest extends FormRequest
{
    public function authorize(): bool
    {
        // Via EmailTemplatePolicy (registered in AuthServiceProvider);
        // route role:admin + controller policy remain defence in depth.
        $user = $this->user();
        if (! $user) {
            return false;
        }
        $templateId = $this->route('templateId') ?? $this->route('template') ?? $this->route('id');
        $template = $templateId instanceof \App\Features\EmailNotifications\Models\EmailTemplate
            ? $templateId
            : (ctype_digit((string) $templateId)
                ? \App\Features\EmailNotifications\Models\EmailTemplate::query()->find($templateId)
                : null);
        if (! $template) {
            // Unknown id: let the controller answer 404 for admins
            // instead of masking it as 403 here.
            return $user->can('create', \App\Features\EmailNotifications\Models\EmailTemplate::class);
        }

        return $user->can('update', $template);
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
            // sometimes+required: absent = unchanged, explicit null = 422.
            'name' => ['sometimes', 'required', 'string', 'max:255', ...$noCrlf],
            'type' => ['sometimes', 'required', 'string', 'max:50', 'regex:/^[a-z0-9_]+$/'],
            'subject' => ['sometimes', 'required', 'string', 'max:255', ...$noCrlf],
            'from_name' => ['sometimes', 'nullable', 'string', 'max:255', ...$noCrlf],
            'from_email' => ['sometimes', 'nullable', 'email', 'max:255', ...$noCrlf],
            'html_body' => ['sometimes', 'required', 'string', 'max:500000'],
            'mjml_body' => ['sometimes', 'required', 'string', 'max:500000'],
            'content' => ['sometimes', 'required', 'string', 'max:500000'],
            'variables' => ['sometimes', 'nullable', 'array', 'max:100'],
            'variables.*' => ['string', 'max:100', 'regex:/^[A-Za-z_][A-Za-z0-9_.]*$/'],
            'is_active' => ['sometimes', 'boolean'],
            'category' => ['sometimes', 'nullable', 'string', 'max:100'],
            'description' => ['sometimes', 'nullable', 'string', 'max:1000'],
        ];
    }
}
