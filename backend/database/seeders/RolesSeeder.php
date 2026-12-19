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
            'superadmin' => 'Super Administrator',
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

        // Restricted-audit permission: held by superadmin role;
        // grantable to others by a superadmin without making them
        // admin/superadmin.
        if (\Illuminate\Support\Facades\Schema::hasTable('permissions')) {
            $permission = \App\Models\Permission::firstOrCreate(
                ['name' => 'audit.view_restricted'],
                ['description' => 'View confidential/restricted audit log rows', 'group' => 'audit', 'riskLevel' => 'high']
            );
            $superadmin = Role::where('name', 'superadmin')->first();
            if ($superadmin) {
                $superadmin->permissions()->syncWithoutDetaching([$permission->id]);
            }
        }
    }
}
