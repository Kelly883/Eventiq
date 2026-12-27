<?php

return [
    /*
    | Public build stamp for GET /version. Only the deployed commit and
    | build time are exposed — never configuration or secrets.
    | Render supplies RENDER_GIT_COMMIT at runtime; BUILD_COMMIT /
    | BUILD_TIME can be set explicitly by any other deploy pipeline.
    | The Docker image stamps storage/build-time.txt at build time.
    | Missing or malformed values are reported as "unknown".
    */
    'commit' => env('BUILD_COMMIT') ?: env('RENDER_GIT_COMMIT'),
    'time' => env('BUILD_TIME'),
    'time_file' => storage_path('build-time.txt'),
];
