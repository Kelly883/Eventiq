<?php

namespace App\Features\Payouts\Requests;

use App\Features\Payouts\Models\Payout;
use Illuminate\Contracts\Validation\Validator;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Http\Exceptions\HttpResponseException;

/**
 * Validates the query-string params for GET /api/organizer/payouts/list.
 *
 * Authorisation ordering is important and deliberately enforced here:
 *   bearer middleware  -> 401  (no / invalid token)
 *   this FormRequest::authorize  -> 403  (authenticated but not an organiser)
 *   this FormRequest::rules       -> 400  (syntactically invalid query params)
 *
 * `authorize()` runs before `validate()`, so a non-organiser receives a clean
 * 403 even if their query string is also malformed (403 takes precedence).
 */
class ListPayoutsRequest extends FormRequest
{
    public function authorize(): bool
    {
        $user = $this->user();

        if (! $user) {
            return false;
        }

        // Organisers (users with an organiser profile) and admins may list payouts.
        // Admins see every organiser's payouts; organisers are scoped in the controller.
        return $user->organizer !== null || $user->isAdmin();
    }

    /**
     * PRD step 156 spells the params camelCase (startDate, endDate,
     * sortBy, sortOrder, ISO8601 dates); the established contract is
     * snake_case Y-m-d. Accept both spellings by normalising the
     * camelCase aliases onto the canonical names before validation,
     * so an invalid alias value is rejected (400) instead of being
     * silently ignored and returning unfiltered payouts.
     */
    protected function prepareForValidation(): void
    {
        $aliases = [
            'startDate' => 'start_date',
            'endDate' => 'end_date',
            'sortBy' => 'sort_by',
            'sortOrder' => 'sort_dir',
        ];
        $merge = [];
        foreach ($aliases as $alias => $canonical) {
            if (! $this->filled($alias)) {
                continue;
            }
            $value = $this->input($alias);
            if (in_array($canonical, ['start_date', 'end_date'], true) && is_string($value)) {
                // ISO8601 datetime -> its calendar date; a bare Y-m-d
                // passes through. Anything else is left untouched so
                // the date_format rule rejects it.
                if (preg_match('/^(\d{4}-\d{2}-\d{2})[T ]/', $value, $m)) {
                    $value = $m[1];
                }
            }
            if ($this->filled($canonical) && (string) $this->input($canonical) !== (string) $value) {
                // Both spellings supplied with different values: mark
                // the conflict for withValidator() to reject as 400.
                $merge['_alias_conflict'] = $canonical;
                continue;
            }
            $merge[$canonical] = $value;
        }
        if ($merge) {
            $this->merge($merge);
        }
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator) {
            if ($this->filled('_alias_conflict')) {
                $validator->errors()->add(
                    $this->input('_alias_conflict'),
                    'Conflicting camelCase and snake_case values for the same parameter.'
                );
            }
        });
    }

    public function rules(): array
    {
        $validStatuses = implode(',', [
            Payout::STATUS_PENDING,
            Payout::STATUS_CALCULATED,
            Payout::STATUS_APPROVED,
            Payout::STATUS_PROCESSING,
            Payout::STATUS_COMPLETED,
            Payout::STATUS_FAILED,
            Payout::STATUS_CANCELLED,
        ]);

        return [
            // Filter: payout status (must be a known status).
            'status'     => ['nullable', 'string', "in:{$validStatuses}"],
            'statuses'   => ['nullable', 'array', 'max:7'],
            'statuses.*' => ['string', "in:{$validStatuses}"],
            // Filter: created_at date window (ISO Y-m-d), inclusive, start <= end.
            'start_date' => ['nullable', 'date_format:Y-m-d'],
            'end_date'   => ['nullable', 'date_format:Y-m-d', 'after_or_equal:start_date'],
            // Pagination: limit (alias of per_page) capped at 100 to prevent huge pulls.
            'limit'      => ['nullable', 'integer', 'min:1', 'max:100'],
            'per_page'   => ['nullable', 'integer', 'min:1', 'max:100'],
            'page'       => ['nullable', 'integer', 'min:1'],
            // Sorting (validated to avoid arbitrary column injection).
            'sort_by'    => ['nullable', 'in:createdAt,payoutAmount,grossRevenue,status'],
            'min_revenue' => ['nullable', 'numeric', 'min:0'],
            'max_revenue' => ['nullable', 'numeric', 'min:0', 'gte:min_revenue'],
            'sort_dir'   => ['nullable', 'in:asc,desc'],
            'currency'   => ['nullable', 'string', 'size:3'],
            'event_id'   => ['nullable', 'integer', 'min:1'],
            'search'     => ['nullable', 'string', 'max:100'],
            '_alias_conflict' => ['nullable', 'string'],
        ];
    }

    public function messages(): array
    {
        return [
            'limit.max'      => 'The limit may not be greater than 100.',
            'per_page.max'   => 'The per_page may not be greater than 100.',
            'sort_by.in'     => 'The sort_by must be one of: createdAt, payoutAmount, grossRevenue, status.',
            'sort_dir.in'    => 'The sort_dir must be one of: asc, desc.',
            'status.in'      => 'The status must be one of: pending, calculated, approved, processing, completed, failed, cancelled.',
            'start_date.date_format' => 'start_date must use the YYYY-MM-DD format.',
            'end_date.date_format'   => 'end_date must use the YYYY-MM-DD format.',
            'end_date.after_or_equal' => 'end_date must be on or after start_date.',
        ];
    }

    /**
     * Use a 400 (Bad Request) rather than Laravel's default 422 so the
     * contract matches the documented API behaviour for invalid params.
     */
    protected function failedValidation(Validator $validator)
    {
        throw new HttpResponseException(
            response()->json([
                'message' => 'The given data was invalid.',
                'errors'  => $validator->errors(),
            ], 400)
        );
    }
}
