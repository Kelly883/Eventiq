<?php

namespace App\Features\Compliance\Requests;

use Illuminate\Foundation\Http\FormRequest;

class AuditLogIndexRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    public function rules(): array
    {
        return [
            'action' => ['nullable', 'string', 'max:100'],
            // camelCase and snake_case both accepted (hook historically
            // sent target_type, which validation silently dropped).
            'targetType' => ['nullable', 'string', 'max:100'],
            'target_type' => ['nullable', 'string', 'max:100'],
            'targetId' => ['nullable', 'string', 'max:255'],
            'target_id' => ['nullable', 'string', 'max:255'],
            'status' => ['nullable', 'in:success,failure,warning,pending'],
            'classification' => ['nullable', 'in:public,internal,confidential,restricted'],
            'userId' => ['nullable', 'string'],
            'user_id' => ['nullable', 'string'],
            'search' => ['nullable', 'string', 'max:255'],
            'tag' => ['nullable', 'string', 'max:255'],
            'from' => ['nullable', 'date'],
            'to' => ['nullable', 'date'],
            'start_date' => ['nullable', 'date'],
            'end_date' => ['nullable', 'date'],
            'sortBy' => ['nullable', 'in:createdAt,action,status'],
            'sortOrder' => ['nullable', 'in:asc,desc'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
            'format' => ['nullable', 'in:csv,json'],
        ];
    }

    /**
     * Normalize to one filter shape. If both `limit` and `per_page`
     * are provided, `limit` wins and is clamped to 100.
     */
    public function validated($key = null, $default = null): array
    {
        $data = parent::validated($key, $default);

        if (is_array($data)) {
            $data = array_merge([
                'action' => null,
                'targetType' => null,
                'target_id' => null,
                'status' => null,
                'classification' => null,
                'userId' => null,
                'search' => null,
                'tag' => null,
                'from' => null,
                'to' => null,
                'sortBy' => 'createdAt',
                'sortOrder' => 'desc',
                'limit' => null,
                'per_page' => 20,
                'format' => 'json',
            ], $data);

            $data['targetType'] ??= $data['target_type'] ?? null;
            $data['target_id'] ??= $data['targetId'] ?? null;
            $data['userId'] ??= $data['user_id'] ?? null;
            $data['from'] ??= $data['start_date'] ?? null;
            $data['to'] ??= $data['end_date'] ?? null;

            if ($data['limit'] !== null && (int) $data['limit'] > 0) {
                $data['per_page'] = min((int) $data['limit'], 100);
            }

            $data['per_page'] = min((int) $data['per_page'], 100);
        }

        return $data;
    }
}
