<?php

namespace App\Features\EventsCalendar\Http\Requests;

use Carbon\Carbon;
use Illuminate\Foundation\Http\FormRequest;

/**
 * Calendar query validation. Canonical params are snake_case
 * (start_date/end_date/min_price/max_price/sort_by/sort, what the
 * frontend sends); PRD step 146 vocabulary (month/week/startDate/
 * endDate/priceMin/priceMax/sortBy/sortOrder) is normalized into the
 * canonical keys in prepareForValidation instead of being silently
 * ignored -- previously ?month=2024-03 returned the current month.
 * An explicitly sent canonical key wins over its alias.
 */
class CalendarFilterRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    protected function prepareForValidation(): void
    {
        $merge = [];

        $aliases = [
            'startDate' => 'start_date',
            'endDate' => 'end_date',
            'priceMin' => 'min_price',
            'priceMax' => 'max_price',
            'sortBy' => 'sort_by',
            'sortOrder' => 'sort',
        ];
        foreach ($aliases as $alias => $canonical) {
            if ($this->exists($alias) && ! $this->exists($canonical)) {
                $merge[$canonical] = $this->input($alias);
            }
        }

        // ?month=YYYY-MM -> that month's local date bounds.
        $month = $this->input('month');
        if (is_string($month) && preg_match('/^(\d{4})-(\d{2})$/', $month, $m)
            && (int) $m[2] >= 1 && (int) $m[2] <= 12) {
            $first = Carbon::create((int) $m[1], (int) $m[2], 1);
            if (! $this->exists('start_date') && ! isset($merge['start_date'])) {
                $merge['start_date'] = $first->toDateString();
            }
            if (! $this->exists('end_date') && ! isset($merge['end_date'])) {
                $merge['end_date'] = $first->copy()->endOfMonth()->toDateString();
            }
        }

        // ?week=YYYY-Www (ISO week) -> Monday..Sunday local bounds.
        $week = $this->input('week');
        if (is_string($week) && preg_match('/^(\d{4})-W(\d{2})$/', $week, $m)
            && (int) $m[2] >= 1 && (int) $m[2] <= 53) {
            $monday = Carbon::now()->setISODate((int) $m[1], (int) $m[2], 1)->startOfDay();
            // setISODate rolls an out-of-range week into the next ISO
            // year; only accept it when it round-trips.
            if ((int) $monday->format('o') === (int) $m[1] && (int) $monday->format('W') === (int) $m[2]) {
                if (! $this->exists('start_date') && ! isset($merge['start_date'])) {
                    $merge['start_date'] = $monday->toDateString();
                }
                if (! $this->exists('end_date') && ! isset($merge['end_date'])) {
                    $merge['end_date'] = $monday->copy()->addDays(6)->toDateString();
                }
            }
        }

        if ($merge !== []) {
            $this->merge($merge);
        }
    }

    public function rules(): array
    {
        return [
            'date' => ['sometimes', 'date_format:Y-m-d'],
            'month' => ['sometimes', 'string', 'regex:/^\d{4}-(0[1-9]|1[0-2])$/'],
            'week' => ['sometimes', 'string', 'regex:/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/'],
            'start_date' => ['sometimes', 'date_format:Y-m-d'],
            'end_date' => ['sometimes', 'date_format:Y-m-d', 'after_or_equal:start_date'],
            'startDate' => ['sometimes', 'date_format:Y-m-d'],
            'endDate' => ['sometimes', 'date_format:Y-m-d'],
            'category' => ['sometimes', 'string', 'max:255'],
            'location' => ['sometimes', 'string', 'max:255'],
            'min_price' => ['sometimes', 'numeric', 'min:0'],
            'max_price' => ['sometimes', 'numeric', 'min:0'], // gte:min_price breaks max-only filters; cross-check in withValidator
            'priceMin' => ['sometimes', 'numeric', 'min:0'],
            'priceMax' => ['sometimes', 'numeric', 'min:0'],
            'organizer_id' => ['sometimes', 'integer', 'min:1'],
            'sort_by' => ['sometimes', 'string', 'in:date,price,popularity'],
            'sortBy' => ['sometimes', 'string', 'in:date,price,popularity'],
            'sort' => ['sometimes', 'string', 'in:asc,desc'],
            'sortOrder' => ['sometimes', 'string', 'in:asc,desc'],
            'page' => ['sometimes', 'integer', 'min:1'],
            // No max rule: per_page above the cap is clamped to 200 in
            // the service rather than rejected.
            'per_page' => ['sometimes', 'integer', 'min:1'],
            'timezone' => ['sometimes', 'string', 'timezone'],
        ];
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator) {
            // An ISO week that does not exist in that year (e.g.
            // 2021-W53) is invalid, not next year's first week.
            $week = $this->input('week');
            if (is_string($week) && preg_match('/^(\d{4})-W(\d{2})$/', $week, $m)) {
                $monday = Carbon::now()->setISODate((int) $m[1], (int) $m[2], 1);
                if ((int) $monday->format('o') !== (int) $m[1] || (int) $monday->format('W') !== (int) $m[2]) {
                    $validator->errors()->add('week', 'The week is not a valid ISO week for that year.');
                }
            }

            $min = $this->input('min_price');
            $max = $this->input('max_price');
            if (is_numeric($min) && is_numeric($max) && (float) $max < (float) $min) {
                $validator->errors()->add('max_price', 'The maximum price must be greater than or equal to the minimum price.');
            }

            $start = $this->input('start_date');
            $end = $this->input('end_date');
            if ($start && $end) {
                $startTs = strtotime($start);
                $endTs = strtotime($end);
                if ($startTs !== false && $endTs !== false) {
                    $days = ($endTs - $startTs) / 86400;
                    if ($days > 365) {
                        $validator->errors()->add('end_date', 'Date range cannot exceed 365 days.');
                    }
                }
            }
        });
    }
}
