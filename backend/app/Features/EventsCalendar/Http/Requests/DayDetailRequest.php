<?php

namespace App\Features\EventsCalendar\Http\Requests;

/**
 * PRD step 146 day-detail request: same filter vocabulary as the
 * calendar index (category/price/location/sort); the :date route
 * param itself is validated in the controller (400 on a malformed
 * or non-existent date).
 */
class DayDetailRequest extends CalendarFilterRequest
{
}
