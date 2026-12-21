<?php

namespace App\Console\Commands;

use App\Features\Compliance\Jobs\GenerateComplianceReportJob;
use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Compliance\Models\ComplianceReportSchedule;
use App\Features\Compliance\Services\ComplianceReportService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Schema;

/**
 * PRD 212: hourly sweep that turns due compliance report schedules
 * into real generations on the compliance queue. Each schedule is
 * advanced before dispatch so a failing queue cannot re-fire the
 * same period every hour; the generation row records the outcome.
 */
class RunScheduledComplianceReports extends Command
{
    protected $signature = 'compliance:run-scheduled-reports';

    protected $description = 'Generate compliance reports for due schedules';

    public function handle(): int
    {
        if (! Schema::hasTable('compliance_report_schedules')) {
            $this->warn('compliance_report_schedules table missing; nothing to do.');

            return self::SUCCESS;
        }

        $due = ComplianceReportSchedule::query()
            ->where('is_active', true)
            ->whereNotNull('next_run_at')
            ->where('next_run_at', '<=', now())
            ->orderBy('next_run_at')
            ->get();

        foreach ($due as $schedule) {
            if (! ComplianceReportService::isSupported($schedule->report_code)) {
                $this->warn("Skipping schedule {$schedule->id}: unsupported report {$schedule->report_code}");
                $schedule->forceFill([
                    'last_run_at' => now(),
                    'next_run_at' => $schedule->computeNextRun(),
                ])->save();
                continue;
            }

            $requester = $schedule->requested_by
                ? \App\Models\User::find($schedule->requested_by)
                : null;
            $generation = ComplianceReportGeneration::create([
                'report_code' => $schedule->report_code,
                'status' => 'queued',
                'requested_by' => $schedule->requested_by,
                'filters' => $schedule->filters ?? [],
                'includes_restricted' => $schedule->report_code === 'access_audit'
                    && (bool) $requester?->canViewRestrictedAudit(),
            ]);

            $schedule->forceFill([
                'last_run_at' => now(),
                'next_run_at' => $schedule->computeNextRun(),
            ])->save();

            GenerateComplianceReportJob::dispatch(
                $generation->id,
                $schedule->report_code,
                $schedule->filters ?? [],
            );
            $this->info("Schedule {$schedule->id} ({$schedule->report_code}) queued generation {$generation->id}.");
        }

        return self::SUCCESS;
    }
}
