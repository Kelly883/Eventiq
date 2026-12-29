<?php

return [
    'apply_batch_size' => (int) env('OFFLINE_SYNC_APPLY_BATCH_SIZE', 25),
    // Offline caches older than this must resync before being trusted
    // at the door (refunds/transfers may have invalidated tickets).
    'max_cache_age_hours' => (int) env('OFFLINE_SYNC_MAX_CACHE_AGE_HOURS', 24),
    // Door window: only events starting within this many hours sync
    // to staff devices. Syncing every future event handed every
    // staff device the attendee list (and formerly raw QR payloads)
    // for events months away; a cache older than max_cache_age is
    // untrusted at the door anyway, so a wider window is useless.
    'door_window_hours' => (int) env('OFFLINE_SYNC_DOOR_WINDOW_HOURS', 24),
];
