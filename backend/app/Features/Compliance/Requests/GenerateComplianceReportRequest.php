<?php

namespace App\Features\Compliance\Requests;

use Illuminate\Foundation\Http\FormRequest;

class GenerateComplianceReportRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    public function rules(): array
    {
        return [
            'reportCode' => ['required', 'string', \Illuminate\Validation\Rule::in(array_keys(config('compliance.reports.definitions', [])))],
            'filters' => ['nullable', 'array'],
            'filters.status' => ['nullable', 'string', 'max:50'],
            'filters.action' => ['nullable', 'string', 'max:100'],
            'filters.user_id' => ['nullable', 'string', 'max:64'],
            'filters.created_from' => ['nullable', 'date'],
            'filters.created_to' => ['nullable', 'date', 'after_or_equal:filters.created_from'],
        ];
    }
}

