<?php

namespace App\Features\Compliance\Services;

use App\Support\AuditSanitizer;
use App\Support\CsvCell;
use Illuminate\Support\Facades\DB;

class ExportService
{

    private function sanitizeRecord(array $record): array
    {
        foreach ($record as $key => $value) {
            if ($value instanceof \BackedEnum) {
                $record[$key] = $value->value;
            }
        }

        return [
            'id' => $record['id'] ?? null,
            'user_id' => $record['user_id'] ?? null,
            'action' => $record['action'] ?? null,
            'target_type' => $record['target_type'] ?? null,
            'target_id' => $record['target_id'] ?? null,
            'target_name' => $record['target_name'] ?? null,
            'status' => $record['status'] ?? null,
            'compliance_classification' => $record['compliance_classification'] ?? null,
            'ip_address' => AuditSanitizer::maskIp($record['ip_address'] ?? null),
            'created_at' => $record['created_at'] ?? null,
        ];
    }

    public function export($payload, string $format = 'csv'): string
    {
        if ($payload instanceof \Illuminate\Database\Eloquent\Builder || $payload instanceof \Illuminate\Database\Query\Builder) {
            return $this->exportFromQuery($payload, $format);
        }

        $sanitized = array_map([$this, 'sanitizeRecord'], is_array($payload) ? $payload : []);

        if ($format === 'json') {
            return json_encode($sanitized, JSON_PRETTY_PRINT);
        }

        return $this->buildCsv($sanitized);
    }

    private function exportFromQuery($query, string $format): string
    {
        if ($format === 'json') {
            $chunks = [];
            $query->orderBy('created_at')->chunk(1000, function ($rows) use (&$chunks) {
                foreach ($rows as $row) {
                    $chunks[] = $this->sanitizeRecord($row->toArray());
                }
            });

            return json_encode(array_values($chunks), JSON_PRETTY_PRINT);
        }

        $buffer = fopen('php://temp', 'r+');
        $firstChunk = true;

        $query->orderBy('created_at')->chunk(1000, function ($rows) use ($buffer, &$firstChunk) {
            $rows = $rows->map(fn($row) => $this->sanitizeRecord($row->toArray()))->all();
            $csv = $this->buildCsv($rows, $firstChunk);
            fwrite($buffer, $csv);
            $firstChunk = false;
        });

        rewind($buffer);
        $content = stream_get_contents($buffer);
        fclose($buffer);

        return $content;
    }

    private function buildCsv(array $records, bool $includeHeader = true): string
    {
        if (empty($records)) {
            return '';
        }

        $lines = [];
        if ($includeHeader) {
            $headers = array_keys($records[0]);
            $lines[] = implode(',', array_map([$this, 'escapeCsvValue'], $headers));
        }

        foreach ($records as $row) {
            $lines[] = implode(',', array_map([$this, 'escapeCsvValue'], $row));
        }

        return implode("\n", $lines) . "\n";
    }

    private function escapeCsvValue(mixed $value): string
    {
        // RFC 4180 quoting + spreadsheet formula-injection guard
        // (target_name is attacker-controlled via event/user names).
        return CsvCell::encode($value);
    }

    /**
     * Streamed, row-capped export: rows are written as they are
     * read (cursor, no whole-result buffering) and output stops
     * at config('compliance.export_max_rows').
     */
    public function streamExport($query, string $format): \Symfony\Component\HttpFoundation\StreamedResponse
    {
        $filename = 'audit-logs-' . now()->format('Y-m-d-H-i-s') . ($format === 'csv' ? '.csv' : '.json');
        $maxRows = max(1, (int) config('compliance.export_max_rows', 10000));

        return response()->stream(function () use ($query, $format, $maxRows) {
            $rows = $query->reorder('created_at')->cursor()->take($maxRows);

            if ($format === 'json') {
                echo "[\n";
                $first = true;
                foreach ($rows as $row) {
                    if (! $first) {
                        echo ",\n";
                    }
                    echo json_encode($this->sanitizeRecord($row->toArray()), JSON_PRETTY_PRINT);
                    $first = false;
                }
                echo "\n]\n";

                return;
            }

            $headerWritten = false;
            foreach ($rows as $row) {
                $record = $this->sanitizeRecord($row->toArray());
                if (! $headerWritten) {
                    echo implode(',', array_map([$this, 'escapeCsvValue'], array_keys($record))) . "\n";
                    $headerWritten = true;
                }
                echo implode(',', array_map([$this, 'escapeCsvValue'], $record)) . "\n";
            }
            if (! $headerWritten) {
                // Header-only CSV for an empty export.
                echo implode(',', array_keys($this->sanitizeRecord([]))) . "\n";
            }
        }, 200, [
            'Content-Type' => $format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
            'X-Export-Max-Rows' => (string) $maxRows,
        ]);
    }
}
