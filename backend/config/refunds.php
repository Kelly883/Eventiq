<?php

return [
    // Days after a rejection during which the requester may appeal.
    'appeal_deadline_days' => (int) env('REFUND_APPEAL_DEADLINE_DAYS', 14),
    // Maximum number of appeals per refund request.
    'max_appeals' => (int) env('REFUND_MAX_APPEALS', 3),
    // Maximum gateway processing attempts before a refund stays failed.
    'max_processing_attempts' => (int) env('REFUND_MAX_PROCESSING_ATTEMPTS', 3),
];
