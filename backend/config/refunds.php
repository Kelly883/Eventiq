<?php

return [
    // Days after a rejection during which the requester may appeal.
    'appeal_deadline_days' => (int) env('REFUND_APPEAL_DEADLINE_DAYS', 14),
    // Maximum number of appeals per refund request.
    'max_appeals' => (int) env('REFUND_MAX_APPEALS', 3),
    // Maximum gateway processing attempts before a refund stays failed.
    'max_processing_attempts' => (int) env('REFUND_MAX_PROCESSING_ATTEMPTS', 3),
    // Legacy email-as-credential for guest refunds. Default OFF:
    // guests must use the signed expiring token emailed to them.
    'allow_guest_email_credential' => (bool) env('REFUND_ALLOW_GUEST_EMAIL_CREDENTIAL', false),
    'guest_token_ttl_minutes' => (int) env('REFUND_GUEST_TOKEN_TTL_MINUTES', 60),
];
