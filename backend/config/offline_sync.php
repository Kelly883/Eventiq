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
    // A client-supplied scanned_at older than this is rejected, not
    // judged at face value: backdating into the event window must
    // not resurrect expired QRs / ended events (audit 2026-12-30
    // #5/#7). Aligned with max_cache_age_hours by default.
    'max_scan_age_hours' => (int) env('OFFLINE_SYNC_MAX_SCAN_AGE_HOURS', 24),
    // A claimed past scan may precede event start by at most this
    // (doors open early); older claims are outside the check-in
    // window. Online scans stamped ~now are unaffected.
    'early_window_hours' => (int) env('OFFLINE_SYNC_EARLY_WINDOW_HOURS', 24),
];
