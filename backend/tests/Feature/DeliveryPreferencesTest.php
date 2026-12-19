<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class DeliveryPreferencesTest extends TestCase
{
    use RefreshDatabase;

    public function test_delivery_preferences_exists(): void
    {
        $this->assertTrue(
            \Illuminate\Support\Facades\Schema::hasTable('delivery_preferences'),
            'delivery_preferences table should exist'
        );
    }
}
