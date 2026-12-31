<?php

namespace App\Features\Compliance\Jobs;

use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Compliance\Services\ComplianceReportService;
use App\Models\User;

use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;


class GenerateComplianceReportJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public function __construct(
        public int $generationId,
        public string $reportCode,
        public array $filters = []
    ) {
        $this->onQueue(config('queue.compliance_queue', 'compliance'));
    }

    public function handle(ComplianceReportService $service): void
    {
        $generation = ComplianceReportGeneration::find($this->generationId);
        if (!$generation) {
            return;
        }

        // Conditional claim: a generation deleted (or already
        // claimed) after dispatch must not be resurrected.
        $claimed = ComplianceReportGeneration::whereKey($generation->id)
            ->whereIn('status', ['queued', 'failed'])
            ->update(['status' => 'processing', 'updated_at' => now()]);
        if ($claimed !== 1) {
            return;
        }
        $generation->refresh();

        try {
            $viewer = $generation->requested_by ? User::find($generation->requested_by) : null;
            // Recompute the restricted-scope snapshot from the
            // viewer's CURRENT rights: rights gained between queue
            // and generation would otherwise put restricted rows in
            // a file whose download gate still says plain-admin.
            if ($generation->report_code === 'access_audit') {
                $generation->includes_restricted = (bool) $viewer?->canViewRestrictedAudit();
                $generation->save();
            }
            $result = $service->generate($this->reportCode, $this->filters, $this->generationId, $viewer);

            // Expecting result to include optional result_location
            $generation->status = 'ready';
            $generation->result_location = $result['result_location'] ?? null;
            $generation->error_message = null;
            $generation->save();
        } catch (\Throwable $e) {
            $generation->status = 'failed';
            // Exception text can carry SQL/paths/hosts; the API
            // presents error_message to admins verbatim.
            $generation->error_message = \App\Support\AuditSanitizer::sanitizeString($e->getMessage());
            $generation->save();
        }
    }
}


