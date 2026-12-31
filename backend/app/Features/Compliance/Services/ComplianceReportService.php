<?php

namespace App\Features\Compliance\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Compliance\Models\AuditLog;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use App\Models\User;
use InvalidArgumentException;

/**
 * Generates real compliance report files (CSV) on the private
 * `local` disk. Previously generate() only counted orders in
 * memory and returned result_location=null, so "ready" reports
 * had no file to download.
 */
class ComplianceReportService
{
    /** @return array<string, array{name: string, description: string}> */
    public static function definitions(): array
    {
        return config('compliance.reports.definitions', []);
    }

    public static function isSupported(string $reportCode): bool
    {
        return array_key_exists($reportCode, self::definitions());
    }

    /** Filter keys a report may carry (generate + schedules). */
    public const FILTER_KEYS = [
        'status', 'action', 'action_prefix', 'classification',
        'user_id', 'created_from', 'created_to', 'batch_size',
    ];

    public static function maxBatchSize(): int
    {
        return max(1, (int) config('compliance.reports.max_batch_size', 1000));
    }

    public static function maxRows(): int
    {
        return max(1, (int) config('compliance.reports.max_rows', 100000));
    }

    /** True (and summary flagged truncated) once the row cap is hit. */
    private function rowBudgetExhausted(array &$summary): bool
    {
        if ($summary['processed'] >= self::maxRows()) {
            $summary['truncated'] = true;

            return true;
        }

        return false;
    }

    /**
     * @return array{queued: bool, result_location: string, summary: array}
     */
    public function generate(string $reportCode, array $filters = [], ?int $generationId = null, ?User $viewer = null): array
    {
        if (! self::isSupported($reportCode)) {
            throw new InvalidArgumentException("Unsupported compliance report code: {$reportCode}");
        }

        // Audit #96: batch_size and total rows are hard-capped no
        // matter what a schedule/generate filter carries — one chunk
        // must never hydrate a whole table, and the CSV accumulated
        // in php://temp must never grow without bound. Unknown
        // filter keys are dropped here as well as at validation.
        $filters = array_intersect_key($filters, array_flip(self::FILTER_KEYS));
        $batchSize = max(1, min(
            self::maxBatchSize(),
            (int) ($filters['batch_size'] ?? config('compliance.reports.batch_size', 250))
        ));
        $summary = [
            'report_code' => $reportCode,
            'processed' => 0,
            'total_amount' => '0.00',
            'status_counts' => [],
            'truncated' => false,
            'max_rows' => self::maxRows(),
        ];

        $handle = fopen('php://temp', 'r+');
        try {
            match ($reportCode) {
                'access_audit' => $this->writeAccessAudit($handle, $filters, $batchSize, $summary, $viewer),
                'order_summary' => $this->writeOrderSummary($handle, $filters, $batchSize, $summary),
                'payment_audit' => $this->writeTableReport($handle, $filters, $batchSize, $summary, 'payments',
                    ['id', 'status', 'amount', 'currency', 'gateway', 'payment_gateway', 'order_id', 'user_id', 'reference', 'created_at'],
                    amountColumn: 'amount'),
                'refund_summary' => $this->writeTableReport($handle, $filters, $batchSize, $summary, 'refund_requests',
                    ['id', 'status', 'original_amount', 'refund_amount', 'currency', 'reason', 'refund_method', 'event_id', 'reference_number', 'created_at'],
                    amountColumn: 'refund_amount'),
                'payout_summary' => $this->writeTableReport($handle, $filters, $batchSize, $summary, 'payouts',
                    ['id', 'status', 'gross_revenue', 'payout_amount', 'currency', 'organizer_id', 'created_at'],
                    amountColumn: 'payout_amount'),
                'user_access' => $this->writeTableReport($handle, $filters, $batchSize, $summary, 'users',
                    ['id', 'role', 'status', 'created_at'],
                    amountColumn: null),
                default => throw new InvalidArgumentException("Unsupported compliance report code: {$reportCode}"),
            };

            // Unguessable object name (audit 2026-12-30 #3): the
            // old generationId-code-timestamp path was enumerable
            // if the bucket ever allowed public GET.
            $path = 'compliance-reports/'
                . ($generationId !== null ? $generationId . '-' : '')
                . $reportCode . '-' . now()->format('YmdHis')
                . '-' . \Illuminate\Support\Str::random(32) . '.csv';

            rewind($handle);
            \App\Support\ObjectStorage::privateDisk()->writeStream($path, $handle);
        } finally {
            fclose($handle);
        }

        Log::info('Compliance report generated', [
            'report_code' => $reportCode,
            'generation_id' => $generationId,
            'processed' => $summary['processed'],
            'result_location' => $path,
        ]);

        return [
            'queued' => false,
            'result_location' => $path,
            'summary' => $summary,
        ];
    }

    private function writeAccessAudit($handle, array $filters, int $batchSize, array &$summary, ?User $viewer = null): void
    {
        fputcsv($handle, ['id', 'action', 'target_type', 'target_id', 'user_id', 'status', 'classification', 'ip_address', 'source', 'created_at']);

        // Same classification gating as audit list/export: plain
        // admins get public/internal only; superadmins and
        // audit.view_restricted holders get everything. A null
        // viewer (requester deleted) fails closed to public/internal.
        $query = AuditLog::query()
            ->visibleTo($viewer)
            ->select(['id', 'action', 'target_type', 'target_id', 'user_id', 'status', 'compliance_classification', 'ip_address', 'source', 'created_at'])
            ->orderBy('created_at');

        if (! empty($filters['action'])) {
            $query->where('action', $filters['action']);
        }
        if (! empty($filters['user_id'])) {
            $query->where('user_id', $filters['user_id']);
        }
        if (! empty($filters['status'])) {
            $query->where('status', $filters['status']);
        }
        if (! empty($filters['classification'])) {
            $query->where('compliance_classification', $filters['classification']);
        }
        if (! empty($filters['action_prefix'])) {
            $escaped = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], (string) $filters['action_prefix']);
            $query->whereRaw("action LIKE ? ESCAPE '!'", [$escaped . '%']);
        }
        $this->applyDateFilters($query, $filters);

        // chunk() (not chunkById): audit ids are UUIDs, and the
        // created_at ordering must be stable across pages.
        $query->chunk($batchSize, function ($logs) use ($handle, &$summary) {
            foreach ($logs as $log) {
                if ($this->rowBudgetExhausted($summary)) return false;
                fputcsv($handle, array_map($this->escapeCell(...), [
                    $log->id,
                    $this->enumValue($log->action),
                    $this->enumValue($log->target_type),
                    $log->target_id,
                    $log->user_id,
                    $this->enumValue($log->status),
                    $this->enumValue($log->compliance_classification),
                    \App\Support\AuditSanitizer::maskIp($log->ip_address), // PRD 294: report files mask IPs like every API surface
                    $log->source,
                    $log->created_at?->toIso8601String(),
                ]));
                $summary['processed']++;
                $status = (string) $this->enumValue($log->status);
                $summary['status_counts'][$status] = ($summary['status_counts'][$status] ?? 0) + 1;
            }
        });
    }

    private function writeOrderSummary($handle, array $filters, int $batchSize, array &$summary): void
    {
        fputcsv($handle, ['id', 'status', 'total_amount', 'currency', 'user_id', 'event_id', 'payment_gateway', 'created_at']);

        $query = Order::query()
            ->select(['id', 'status', 'total_amount', 'currency', 'user_id', 'event_id', 'payment_gateway', 'created_at'])
            ->orderBy('id');

        if (! empty($filters['status'])) {
            $query->where('status', $filters['status']);
        }
        $this->applyDateFilters($query, $filters);

        $total = '0';
        $query->chunkById($batchSize, function ($orders) use ($handle, &$summary, &$total) {
            foreach ($orders as $order) {
                if ($this->rowBudgetExhausted($summary)) return false;
                fputcsv($handle, array_map($this->escapeCell(...), [
                    $order->id,
                    $order->status,
                    number_format((float) $order->total_amount, 2, '.', ''),
                    $order->currency,
                    $order->user_id,
                    $order->event_id,
                    $order->payment_gateway,
                    $order->created_at?->toIso8601String(),
                ]));
                $summary['processed']++;
                $total = bcadd($total, number_format((float) $order->total_amount, 2, '.', ''), 2);
                $status = (string) $order->status;
                $summary['status_counts'][$status] = ($summary['status_counts'][$status] ?? 0) + 1;
            }
        });
        $summary['total_amount'] = $total;
    }

    /**
     * Generic CSV writer for the PRD 212 templates. Only columns that
     * exist on the table are selected (schema varies across migration
     * generations), PII columns are never in the candidate lists, and
     * status/date filters apply when the columns exist.
     */
    private function writeTableReport($handle, array $filters, int $batchSize, array &$summary, string $table, array $candidates, ?string $amountColumn): void
    {
        $columns = array_values(array_filter(
            $candidates,
            fn ($c) => \Illuminate\Support\Facades\Schema::hasColumn($table, $c)
        ));
        if ($columns === []) {
            throw new InvalidArgumentException("Report table {$table} has none of the expected columns.");
        }
        fputcsv($handle, $columns);

        $query = \Illuminate\Support\Facades\DB::table($table)->select($columns);
        if (! empty($filters['status']) && in_array('status', $columns, true)) {
            $query->where('status', $filters['status']);
        }
        if (in_array('created_at', $columns, true)) {
            $this->applyDateFilters($query, $filters);
            $query->orderBy('created_at');
        }
        if (in_array('id', $columns, true)) {
            $query->orderBy('id');
        }

        $total = '0';
        $query->chunk($batchSize, function ($rows) use ($handle, &$summary, &$total, $columns, $amountColumn) {
            foreach ($rows as $row) {
                if ($this->rowBudgetExhausted($summary)) return false;
                fputcsv($handle, array_map(
                    $this->escapeCell(...),
                    array_map(fn ($c) => $row->{$c} ?? null, $columns)
                ));
                $summary['processed']++;
                if (in_array('status', $columns, true)) {
                    $status = (string) ($row->status ?? '');
                    $summary['status_counts'][$status] = ($summary['status_counts'][$status] ?? 0) + 1;
                }
                if ($amountColumn !== null && isset($row->{$amountColumn}) && is_numeric($row->{$amountColumn})) {
                    $total = bcadd($total, number_format((float) $row->{$amountColumn}, 2, '.', ''), 2);
                }
            }
        });
        $summary['total_amount'] = $total;
    }

    private function applyDateFilters($query, array $filters): void
    {
        if (! empty($filters['created_from'])) {
            $query->where('created_at', '>=', $filters['created_from']);
        }
        if (! empty($filters['created_to'])) {
            $query->where('created_at', '<=', $filters['created_to']);
        }
    }

    private function enumValue(mixed $value): ?string
    {
        return $value instanceof \BackedEnum ? $value->value : ($value !== null ? (string) $value : null);
    }

    /** Spreadsheet formula-injection guard for exported cells. */
    private function escapeCell(mixed $cell): mixed
    {
        if (is_string($cell) && $cell !== '' && ! is_numeric($cell) && preg_match('/^\s*[=+\-@|]/', $cell)) {
            return "'" . $cell;
        }

        return $cell;
    }
}
