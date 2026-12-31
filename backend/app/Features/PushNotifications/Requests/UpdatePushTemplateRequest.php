<?php

namespace App\Features\PushNotifications\Requests;

use Illuminate\Foundation\Http\FormRequest;

class UpdatePushTemplateRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user()?->isAdmin() ?? false;
    }

    protected function prepareForValidation(): void
    {
        $merge = [];
        if (! $this->has('is_active') && $this->has('isActive')) {
            $merge['is_active'] = $this->input('isActive');
        }
        if (! $this->has('click_action') && $this->has('clickAction')) {
            $merge['click_action'] = $this->input('clickAction');
        }
        if (! $this->has('collapse_key') && $this->has('collapseKey')) {
            $merge['collapse_key'] = $this->input('collapseKey');
        }
        if ($merge) {
            $this->merge($merge);
        }
    }

    public function rules(): array
    {
        $noCrlf = ['not_regex:/[\r\n]/', 'not_regex:/<[^>]+>/']; // plain-text push: no HTML/script (PRD 290)

        return [
            'name' => ['sometimes', 'required', 'string', 'max:255', ...$noCrlf],
            'type' => ['sometimes', 'required', 'string', 'max:50', 'regex:/^[a-z0-9_]+$/'],
            'title' => ['sometimes', 'required', 'string', 'max:65', ...$noCrlf],
            'body' => ['sometimes', 'required', 'string', 'max:178', 'not_regex:/<[^>]+>/'],
            'variables' => ['sometimes', 'nullable', 'array', 'max:100'],
            'variables.*' => ['string', 'max:100', 'regex:/^[A-Za-z_][A-Za-z0-9_.]*$/'],
            'is_active' => ['sometimes', 'boolean'],
            'priority' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:10'],
            'badge' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:999'],
            'sound' => ['sometimes', 'nullable', 'string', 'max:255', 'not_regex:/[\r\n]/'],
            // Deep link: in-app path or https URL only — no
            // javascript:/data:/custom-scheme click targets.
            'click_action' => ['sometimes', 'nullable', 'string', 'max:255',
                'regex:#^(https://[^\s]+|/[A-Za-z0-9/_\-\.\?=&%]*)$#'],
            'collapse_key' => ['sometimes', 'nullable', 'string', 'max:255', 'not_regex:/[\r\n]/'],
        ];
    }
}
