<?php

return [
    'apply_batch_size' => (int) env('OFFLINE_SYNC_APPLY_BATCH_SIZE', 25),
    // Offline caches older than this must resync before being trusted
    // at the door (refunds/transfers may have invalidated tickets).
    'max_cache_age_hours' => (int) env('OFFLINE_SYNC_MAX_CACHE_AGE_HOURS', 24),
];
