<?php

namespace App\Features\EmailNotifications\Services;

use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Resolves the ONE active DB template per type for real mailers and
 * push writers. Returns null when no active template exists (or its
 * required variables cannot be filled) so callers use their hardcoded
 * fallback body — a broken/inactive template can never blank a
 * transactional email or push.
 */
class TemplateResolver
{
    public static function activeEmail(string $type): ?EmailTemplate
    {
        if (! Schema::hasTable('email_templates')) {
            return null;
        }

        return EmailTemplate::query()
            ->where('type', $type)
            ->where('is_active', true)
            ->orderByDesc('updated_at')
            ->first();
    }

    public static function activePush(string $type): ?PushNotificationTemplate
    {
        if (! Schema::hasTable('push_notification_templates')) {
            return null;
        }

        return PushNotificationTemplate::query()
            ->where('type', $type)
            ->where('is_active', true)
            ->orderByDesc('updated_at')
            ->first();
    }

    /**
     * Render an email type from the DB template.
     *
     * @param  array<int,string>  $required  placeholders that must resolve
     *                                       non-empty (e.g. reset.url)
     * @return array{subject:string, html:string, from_name:?string, from_email:?string, template_id:mixed}|null
     */
    public static function renderEmail(string $type, array $variables, array $required = []): ?array
    {
        $template = self::activeEmail($type);
        if (! $template || trim((string) $template->html_body) === '') {
            return null;
        }
        $variables += ['company.name' => config('app.name', 'Eventiq')];
        $subject = TemplateRenderer::render((string) $template->subject, $variables, escapeHtml: false);
        $body = TemplateRenderer::render((string) $template->html_body, $variables, escapeHtml: true);

        foreach ($required as $key) {
            if (in_array($key, $body['missing'], true) && in_array($key, $subject['missing'], true)) {
                Log::warning('TemplateResolver: required variable missing, using fallback', [
                    'type' => $type, 'variable' => $key,
                ]);

                return null;
            }
            // Required value present in variables but template dropped
            // the placeholder entirely (e.g. reset link removed by an
            // admin edit): fall back rather than send a useless mail.
            $placeholders = array_merge(
                TemplateRenderer::placeholders((string) $template->subject),
                TemplateRenderer::placeholders((string) $template->html_body),
            );
            if (! in_array($key, $placeholders, true)) {
                Log::warning('TemplateResolver: required placeholder absent from template, using fallback', [
                    'type' => $type, 'variable' => $key,
                ]);

                return null;
            }
        }
        if (trim(strip_tags($body['text'])) === '' && ! str_contains($body['text'], '<img')) {
            return null;
        }

        return [
            'subject' => HtmlSanitizer::headerLine($subject['text']),
            'html' => HtmlSanitizer::clean($body['text']),
            'from_name' => $template->from_name ? HtmlSanitizer::headerLine($template->from_name) : null,
            'from_email' => $template->from_email,
            'template_id' => $template->id,
        ];
    }

    /**
     * Render a push type from the DB template. Only used when every
     * placeholder in the template can be filled from $variables;
     * otherwise null and the writer's concrete title/body is sent.
     *
     * @return array{title:string, body:string, template_id:mixed}|null
     */
    public static function renderPush(string $type, array $variables): ?array
    {
        $template = self::activePush($type);
        if (! $template) {
            return null;
        }
        $needed = array_merge(
            TemplateRenderer::placeholders((string) $template->title),
            TemplateRenderer::placeholders((string) $template->body),
        );
        foreach ($needed as $key) {
            $value = $variables[$key] ?? \Illuminate\Support\Arr::get($variables, $key);
            if ($value === null || $value === '' || ! is_scalar($value)) {
                return null;
            }
        }
        $parts = $template->renderParts($variables);
        if (trim($parts['title']) === '' || trim($parts['body']) === '') {
            return null;
        }

        return ['title' => $parts['title'], 'body' => $parts['body'], 'template_id' => $template->id];
    }

    /** Deactivate other active templates of the same type (unique-active invariant). */
    public static function deactivateSiblings(string $modelClass, $keepId, string $type): void
    {
        $modelClass::query()
            ->where('type', $type)
            ->where('is_active', true)
            ->where('id', '!=', $keepId)
            ->update(['is_active' => false]);
    }
}
