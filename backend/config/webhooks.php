<?php
return [
    'enabled' => env('WEBHOOKS_ENABLED', true),
    // http only for local/testing; production receivers must be https.
    'allow_http' => env('WEBHOOKS_ALLOW_HTTP', false),
    'max_attempts' => (int) env('WEBHOOKS_MAX_ATTEMPTS', 5),
    'backoff_base_seconds' => (int) env('WEBHOOKS_BACKOFF_BASE_SECONDS', 60),
    'backoff_cap_seconds' => (int) env('WEBHOOKS_BACKOFF_CAP_SECONDS', 3600),
    'timeout_seconds' => (int) env('WEBHOOKS_TIMEOUT_SECONDS', 10),
    'max_redirects' => 3,
    'response_body_cap_bytes' => 8192,
    'payload_cap_bytes' => 65536,
    'queue' => env('WEBHOOKS_QUEUE', 'webhooks'),
];
