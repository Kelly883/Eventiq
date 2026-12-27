<?php

namespace Tests\Feature;

use Tests\TestCase;

class VersionEndpointTest extends TestCase
{
    public function test_reports_unknown_when_build_details_absent(): void
    {
        config([
            'build.commit' => null,
            'build.time' => null,
            'build.time_file' => storage_path('nonexistent-build-time.txt'),
        ]);

        $this->getJson('/version')
            ->assertOk()
            ->assertExactJson(['commit' => 'unknown', 'build_time' => 'unknown'])
            ->assertHeader('Cache-Control', 'no-store, private');
    }

    public function test_reports_commit_and_build_time_when_stamped(): void
    {
        config([
            'build.commit' => '651F51D36BDB44E94409F1A73943377E11BD4667',
            'build.time' => '2026-12-27T20:17:00Z',
        ]);

        $this->getJson('/version')
            ->assertOk()
            ->assertExactJson([
                'commit' => '651f51d36bdb44e94409f1a73943377e11bd4667',
                'build_time' => '2026-12-27T20:17:00Z',
            ]);
    }

    public function test_malformed_build_details_are_unknown_not_echoed(): void
    {
        config([
            'build.commit' => 'not-a-commit; rm -rf',
            'build.time' => 'whenever',
            'build.time_file' => storage_path('nonexistent-build-time.txt'),
        ]);

        $this->getJson('/version')
            ->assertOk()
            ->assertExactJson(['commit' => 'unknown', 'build_time' => 'unknown']);
    }
}
