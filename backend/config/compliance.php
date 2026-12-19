<?php

return [
    // Hard cap for streamed audit-log exports (rows).
    'export_max_rows' => (int) env('COMPLIANCE_EXPORT_MAX_ROWS', 10000),
    'reports' => [
        'batch_size' => (int) env('COMPLIANCE_REPORT_BATCH_SIZE', 250),
        // Report codes the generate endpoint accepts. Each maps to a
        // real CSV writer in ComplianceReportService; unknown codes
        // are rejected 422 instead of queueing a report that can
        // never produce a file.
        'definitions' => [
            'access_audit' => [
                'name' => 'Access Audit Report',
                'description' => 'Audit log entries (actor, action, target, status, IP) as CSV.',
            ],
            'order_summary' => [
                'name' => 'Order Summary Report',
                'description' => 'Orders with status, total amount and gateway as CSV.',
            ],
        ],
    ],
];
