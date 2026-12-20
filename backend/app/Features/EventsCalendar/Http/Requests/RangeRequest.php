<?php

namespace App\Features\EventsCalendar\Http\Requests;

/**
 * PRD step 146 range request: start/end are required (canonical
 * start_date/end_date or PRD startDate/endDate, normalized by the
 * parent) and end must not precede start. Equal bounds are a valid
 * single-day range.
 */
class RangeRequest extends CalendarFilterRequest
{
    public function rules(): array
    {
        return array_merge(parent::rules(), [
            'start_date' => ['required', 'date_format:Y-m-d'],
            'end_date' => ['required', 'date_format:Y-m-d', 'after_or_equal:start_date'],
        ]);
    }
}
