<?php

namespace App\Features\Compliance\Requests;

use Illuminate\Foundation\Http\FormRequest;

class GenerateComplianceReportRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * PRD step 158 shape {reportType, startDate, endDate,
     * classification, format} maps onto the established
     * {reportCode: access_audit, filters} contract. Only CSV is
     * actually generated, so other formats are rejected (422)
     * rather than silently producing a CSV named as PDF/JSON.
     */
    protected function prepareForValidation(): void
    {
        if (! $this->filled('reportType') || $this->filled('reportCode')) {
            return;
        }
        $filters = is_array($this->input('filters')) ? $this->input('filters') : [];
        $filters['created_from'] ??= $this->input('startDate');
        $filters['created_to'] ??= $this->input('endDate');
        if ($this->filled('classification')) {
            $filters['classification'] ??= $this->input('classification');
        }
        match ($this->input('reportType')) {
            'payment_audit' => $filters['action_prefix'] ??= 'payment',
            'refund_audit' => $filters['action_prefix'] ??= 'refund',
            'incident_report' => $filters['status'] ??= 'failure',
            default => null,
        };
        $this->merge(['reportCode' => 'access_audit', 'filters' => $filters]);
    }

    public function rules(): array
    {
        return [
            'reportCode' => ['required_without:reportType', 'string', \Illuminate\Validation\Rule::in(array_keys(config('compliance.reports.definitions', [])))],
            'reportType' => ['nullable', 'string', 'in:data_access,user_activity,payment_audit,refund_audit,data_retention,incident_report'],
            'startDate' => ['required_with:reportType', 'nullable', 'date'],
            'endDate' => ['required_with:reportType', 'nullable', 'date', 'after_or_equal:startDate', 'before_or_equal:now'],
            'classification' => ['nullable', 'in:public,internal,confidential,restricted'],
            'format' => ['nullable', 'in:csv'],
            'filters' => ['nullable', 'array'],
            'filters.status' => ['nullable', 'string', 'max:50'],
            'filters.action' => ['nullable', 'string', 'max:100'],
            'filters.action_prefix' => ['nullable', 'string', 'max:100'],
            'filters.classification' => ['nullable', 'in:public,internal,confidential,restricted'],
            'filters.user_id' => ['nullable', 'string', 'max:64'],
            'filters.created_from' => ['nullable', 'date'],
            'filters.created_to' => ['nullable', 'date', 'after_or_equal:filters.created_from'],
            // Audit #96: bounded here and clamped again in the service.
            'filters.batch_size' => ['nullable', 'integer', 'min:1', 'max:' . \App\Features\Compliance\Services\ComplianceReportService::maxBatchSize()],
        ];
    }
}
