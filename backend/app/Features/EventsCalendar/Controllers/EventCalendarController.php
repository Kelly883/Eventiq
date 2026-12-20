<?php

namespace App\Features\EventsCalendar\Controllers;

use App\Features\EventsCalendar\Http\Requests\CalendarFilterRequest;
use App\Features\EventsCalendar\Http\Requests\DayDetailRequest;
use App\Features\EventsCalendar\Http\Requests\RangeRequest;
use App\Features\EventsCalendar\Services\EventCalendarService;
use App\Http\Controllers\Controller;

class EventCalendarController extends Controller
{
    public function __construct(private readonly EventCalendarService $calendarService)
    {
    }

    public function index(CalendarFilterRequest $request)
    {
        return response()->json([
            'success' => true,
            'data' => $this->calendarService->getMonthOverview($request->validated()),
        ])->withHeaders([
            'Cache-Control' => 'public, max-age=60',
            'Vary' => 'Accept-Encoding, Timezone',
        ]);
    }

    public function dayDetail(string $date, DayDetailRequest $request)
    {
        // Validate format AND that the date exists: 2026-02-30 must be
        // a 400, not silently rolled over to March by date parsing.
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $date, $m)
            || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            return response()->json([
                'success' => false,
                'message' => 'Invalid date format. Expected Y-m-d.',
            ], 400);
        }

        $data = $request->validated();
        $data['date'] = $date;

        return response()->json([
            'success' => true,
            'data' => $this->calendarService->getDayDetails($data),
        ])->withHeaders([
            'Cache-Control' => 'public, max-age=60',
            'Vary' => 'Accept-Encoding, Timezone',
        ]);
    }

    public function range(RangeRequest $request)
    {
        return response()->json([
            'success' => true,
            'data' => $this->calendarService->getRangeOverview($request->validated()),
        ])->withHeaders([
            'Cache-Control' => 'public, max-age=60',
            'Vary' => 'Accept-Encoding, Timezone',
        ]);
    }
}
