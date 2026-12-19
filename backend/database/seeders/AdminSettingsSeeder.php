<?php

namespace Database\Seeders;

use App\Features\admin\Models\AdminSettings;
use Illuminate\Database\Seeder;

/**
 * Sensible platform defaults for the admin settings API.
 *
 * Idempotent: existing keys are left untouched (admin edits survive
 * re-seeding). NOT wired into DatabaseSeeder and must not auto-run in
 * production — run explicitly once:
 *   php artisan db:seed --class=AdminSettingsSeeder
 */
class AdminSettingsSeeder extends Seeder
{
    public function run(): void
    {
        $defaults = [
            // key, value, value_type, category, description, editable
            ['platform.name', 'Eventiq', 'string', 'platform', 'Public platform name', true],
            ['platform.maintenance_mode', false, 'boolean', 'platform', 'When true, non-admin traffic is blocked', true],
            ['platform.support_email', 'support@eventiq.example', 'string', 'platform', 'Support contact email shown to users', true],
            ['payments.default_currency', 'NGN', 'string', 'payments', 'Default settlement/display currency', true],
            ['payments.platform_commission_percentage', 10, 'number', 'payments', 'Default platform commission percentage', true],
            ['fraud.auto_block_threshold', 70, 'number', 'fraud', 'Risk score at/above which transactions auto-block', true],
            ['fraud.review_threshold', 40, 'number', 'fraud', 'Risk score at/above which transactions need review', true],
            ['notifications.push_enabled', true, 'boolean', 'notifications', 'Master switch for push notifications', true],
            ['notifications.email_enabled', true, 'boolean', 'notifications', 'Master switch for transactional email', true],
            ['system.audit_retention_days', 2555, 'number', 'system', 'Audit log retention period in days', false],
        ];

        foreach ($defaults as [$key, $value, $type, $category, $description, $editable]) {
            AdminSettings::firstOrCreate(
                ['setting_key' => $key],
                [
                    'setting_value' => $value,
                    'value_type' => $type,
                    'category' => $category,
                    'description' => $description,
                    'is_editable' => $editable,
                ]
            );
        }
    }
}
