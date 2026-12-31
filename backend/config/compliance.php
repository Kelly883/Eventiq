<?php

return [
    // Hard cap for streamed audit-log exports (rows).
    'export_max_rows' => (int) env('COMPLIANCE_EXPORT_MAX_ROWS', 10000),
    'reports' => [
        'batch_size' => (int) env('COMPLIANCE_REPORT_BATCH_SIZE', 250),
        // Audit #96 hard caps: a filter-supplied batch_size can
        // never exceed max_batch_size, and a report writes at most
        // max_rows rows (summary.truncated flags the cut).
        'max_batch_size' => (int) env('COMPLIANCE_REPORT_MAX_BATCH_SIZE', 1000),
        'max_rows' => (int) env('COMPLIANCE_REPORT_MAX_ROWS', 100000),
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
            // PRD 212: six pre-built templates, each with a real writer
            // in ComplianceReportService (no definition without data).
            'payment_audit' => [
                'name' => 'Payment Audit Trail',
                'description' => 'Payments with status, amount, gateway and order reference as CSV.',
            ],
            'refund_summary' => [
                'name' => 'Refund Summary Report',
                'description' => 'Refund requests with status, amounts, reason and method as CSV (explanations and guest emails excluded).',
            ],
            'payout_summary' => [
                'name' => 'Payout Summary Report',
                'description' => 'Organizer payouts with status, gross revenue and net amount as CSV.',
            ],
            'user_access' => [
                'name' => 'User Access Report',
                'description' => 'User accounts with role, status and registration date as CSV (emails excluded).',
            ],
        ],
    ],
];
