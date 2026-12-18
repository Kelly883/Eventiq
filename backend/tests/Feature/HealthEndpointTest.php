<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class HealthEndpointTest extends TestCase
{
    public function test_health_returns_ok_when_database_reachable(): void
    {
        $this->get('/health')
            ->assertOk()
            ->assertJson(['status' => 'ok', 'database' => 'ok']);
    }

    public function test_health_returns_503_when_database_unreachable(): void
    {
        DB::shouldReceive('select')->andThrow(new \RuntimeException('connection refused'));

        $this->get('/health')
            ->assertStatus(503)
            ->assertJson(['status' => 'error', 'database' => 'unavailable']);
    }
}
