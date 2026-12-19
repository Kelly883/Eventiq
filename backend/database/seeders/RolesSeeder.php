<?php

namespace Database\Seeders;

use App\Models\Role;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\Schema;

/**
 * Canonical system roles. Idempotent; also ensured by migration
 * 2026_12_18_000006 for venue_staff so production does not depend
 * on seeders having run.
 */
class RolesSeeder extends Seeder
{
    public function run(): void
    {
        $roles = [
            'admin' => 'Administrator',
            'organizer' => 'Organizer',
            'attendee' => 'Attendee',
            'venue_staff' => 'Venue door staff (check-in for assigned events)',
        ];

        foreach ($roles as $name => $description) {
            $attributes = [];
            if (Schema::hasColumn('roles', 'description')) {
                $attributes['description'] = $description;
            }
            if (Schema::hasColumn('roles', 'isSystemRole')) {
                $attributes['isSystemRole'] = true;
            }
            Role::firstOrCreate(['name' => $name], $attributes);
        }
    }
}
