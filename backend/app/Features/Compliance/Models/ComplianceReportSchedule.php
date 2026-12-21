<?php

namespace App\Features\Compliance\Models;

use Illuminate\Database\Eloquent\Model;

class ComplianceReportSchedule extends Model
{
    protected $table = 'compliance_report_schedules';

    protected $fillable = [
        'report_code',
        'frequency',
        'filters',
        'requested_by',
        'is_active',
        'next_run_at',
        'last_run_at',
    ];

    protected $casts = [
        'filters' => 'array',
        'is_active' => 'boolean',
        'next_run_at' => 'datetime',
        'last_run_at' => 'datetime',
    ];

    public const FREQUENCIES = ['daily', 'weekly', 'monthly'];

    /** Next run strictly after $from for this schedule's frequency. */
    public function computeNextRun(?\Illuminate\Support\Carbon $from = null): \Illuminate\Support\Carbon
    {
        $from ??= now();

        return match ($this->frequency) {
            'weekly' => $from->copy()->addWeek(),
            'monthly' => $from->copy()->addMonthNoOverflow(),
            default => $from->copy()->addDay(),
        };
    }
}
