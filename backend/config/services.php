<?php

return [

    'postmark' => [
        'token' => env('POSTMARK_TOKEN'),
    ],

    'resend' => [
        'key' => env('RESEND_KEY'),
    ],

    'ses' => [
        'key' => env('AWS_ACCESS_KEY_ID'),
        'secret' => env('AWS_SECRET_ACCESS_KEY'),
        'region' => env('AWS_DEFAULT_REGION', 'us-east-1'),
    ],

    'slack' => [
        'notifications' => [
            'bot_user_oauth_token' => env('SLACK_BOT_USER_OAUTH_TOKEN'),
            'channel' => env('SLACK_BOT_USER_DEFAULT_CHANNEL'),
        ],
    ],

    'turnstile' => [
        'secret' => env('TURNSTILE_SECRET_KEY'),
        'site_key' => env('TURNSTILE_SITE_KEY'),
        'enabled' => env('TURNSTILE_ENABLED', false),
        'hostnames' => env('TURNSTILE_HOSTNAMES', ''),
    ],

    // VirusTotalScanner reads services.virustotal.* — this block was
    // missing entirely, so a configured VIRUSTOTAL_API_KEY was never
    // seen and scanning silently fell back to basic validation.
    'virustotal' => [
        'api_key' => env('VIRUSTOTAL_API_KEY'),
        'base_url' => env('VIRUSTOTAL_BASE_URL', 'https://www.virustotal.com/api/v3'),
    ],

    'clamav' => [
        'enabled' => env('CLAMAV_ENABLED', false),
        'path' => env('CLAMAV_PATH', '/usr/bin/clamscan'),
        'socket' => env('CLAMAV_SOCKET', '/var/run/clamav/clamd.ctl'),
        'host' => env('CLAMAV_HOST', '127.0.0.1'),
        'port' => env('CLAMAV_PORT', 3310),
        'timeout' => env('CLAMAV_TIMEOUT', 10),
        'fail_open' => env('CLAMAV_FAIL_OPEN', false),
    ],

];
