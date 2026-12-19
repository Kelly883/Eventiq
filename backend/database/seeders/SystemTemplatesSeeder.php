<?php

namespace Database\Seeders;

use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Features\EmailNotifications\Services\SystemTemplateCatalog;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use Illuminate\Database\Seeder;

/**
 * Seeds the system email/push templates idempotently:
 *   php artisan db:seed --class=SystemTemplatesSeeder
 * Existing templates (including admin edits) are never overwritten;
 * a missing type is created active, an existing inactive system
 * template is left as the admin set it.
 */
class SystemTemplatesSeeder extends Seeder
{
    public function run(): void
    {
        foreach (SystemTemplateCatalog::email() as $type => $definition) {
            $existing = EmailTemplate::withTrashed()->where('type', $type)
                ->where('is_system_template', true)->first()
                ?? EmailTemplate::where('type', $type)->where('is_active', true)->first();
            if ($existing) {
                continue;
            }
            EmailTemplate::create([
                'name' => $definition['name'],
                'type' => $type,
                'subject' => $definition['subject'],
                'html_body' => $definition['html_body'],
                'variables' => $definition['variables'],
                'is_active' => true,
                'is_system_template' => true,
                'category' => 'system',
            ]);
        }

        foreach (SystemTemplateCatalog::push() as $type => $definition) {
            $existing = PushNotificationTemplate::withTrashed()->where('type', $type)
                ->where('is_system_template', true)->first()
                ?? PushNotificationTemplate::where('type', $type)->where('is_active', true)->first();
            if ($existing) {
                continue;
            }
            PushNotificationTemplate::create([
                'name' => $definition['name'],
                'type' => $type,
                'title' => $definition['title'],
                'body' => $definition['body'],
                'variables' => $definition['variables'],
                'is_active' => true,
                'is_system_template' => true,
            ]);
        }
    }
}
