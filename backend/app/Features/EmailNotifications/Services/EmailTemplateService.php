<?php

namespace App\Features\EmailNotifications\Services;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Mail\TestEmailMailable;
use App\Services\MjmlRenderer;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;

class EmailTemplateService
{
    public function __construct(
        private MjmlRenderer $mjmlRenderer,
        private ?AuditLogService $auditLogService = null,
    ) {
    }

    /**
     * Create/update a template. mjml_body is preserved (sanitized, PRD 276) and
     * compiled to html_body; an explicit html_body edit clears
     * mjml_body so the editor never resurrects stale MJML (selection
     * sync). Activating deactivates siblings of the same type.
     *
     * @return array{template: EmailTemplate, warnings: array<int,string>, errors: array<int,string>}
     */
    public function save(array $data, ?EmailTemplate $template = null): array
    {
        $warnings = [];
        $errors = [];
        $attributes = [];
        foreach (['name', 'type', 'subject', 'from_name', 'from_email', 'variables',
            'is_active', 'category', 'description'] as $field) {
            if (array_key_exists($field, $data)) {
                $attributes[$field] = $data[$field];
            }
        }
        if (isset($attributes['subject'])) {
            $attributes['subject'] = HtmlSanitizer::headerLine($attributes['subject']);
        }
        if (! empty($attributes['from_name'])) {
            $attributes['from_name'] = HtmlSanitizer::headerLine($attributes['from_name']);
        }

        $hasMjml = ! empty($data['mjml_body']);
        $hasHtml = ! empty($data['html_body']);
        if ($hasMjml) {
            // PRD 276: never persist dangerous MJML source verbatim.
            $data['mjml_body'] = HtmlSanitizer::cleanMjml($data['mjml_body']);
            $attributes['mjml_body'] = $data['mjml_body'];
            $compiled = $this->compileMjml($data['mjml_body']);
            if ($compiled['html'] !== null && trim(strip_tags($compiled['html'])) !== '') {
                $attributes['html_body'] = $compiled['html'];
            } elseif ($hasHtml) {
                $attributes['html_body'] = $data['html_body'];
            } elseif (! $template) {
                $attributes['html_body'] = $compiled['html'] ?? '';
            }
            $warnings = array_merge($warnings, $compiled['warnings']);
            $errors = array_merge($errors, $compiled['errors']);
        } elseif ($hasHtml) {
            $attributes['html_body'] = $data['html_body'];
            $attributes['mjml_body'] = null;
        } elseif (! $template) {
            $attributes['html_body'] = $data['html_body'] ?? '';
            $attributes['mjml_body'] = isset($data['mjml_body'])
                ? HtmlSanitizer::cleanMjml($data['mjml_body']) : null;
        }

        if ($template) {
            $template->update($attributes);
            $template->refresh();
        } else {
            $attributes += ['is_active' => true, 'variables' => []];
            $template = EmailTemplate::create($attributes);
        }

        return ['template' => $template, 'warnings' => $warnings, 'errors' => $errors];
    }

    /**
     * Queue a rendered test email (sample variables), deduped and
     * audited. Same admin+template+recipient within a minute (or same
     * explicit idempotency key) queues only once.
     *
     * @return array{status: string, subject: string}
     */
    public function sendTest(
        EmailTemplate $template,
        string $toEmail,
        ?string $actorId = null,
        ?string $idempotencyKey = null,
        array $variables = [],
    ): array {
        $variables += SystemTemplateCatalog::sampleVariables($template->type);
        $rendered = $template->renderParts($variables);
        $subject = '[TEST] '.HtmlSanitizer::headerLine($rendered['subject']);

        $dedupeKey = 'email-template-test:'.hash('sha256', implode('|', [
            $actorId ?? 'system', (string) $template->id, strtolower($toEmail),
            $idempotencyKey ?: (string) intdiv(time(), 60),
        ]));
        if (! Cache::add($dedupeKey, true, now()->addMinutes(10))) {
            return ['status' => 'duplicate', 'subject' => $subject];
        }
        try {
            Mail::to($toEmail)->queue(new TestEmailMailable(
                htmlContent: HtmlSanitizer::clean($rendered['html']),
                recipientEmail: $toEmail,
                subject: $subject,
                fromEmail: $template->from_email,
                fromName: $template->from_name,
            ));
        } catch (\Throwable $e) {
            Cache::forget($dedupeKey);
            throw $e;
        }
        $this->audit('email_template.test_sent', $template, $actorId, [
            'recipient' => $toEmail, 'subject' => $subject,
            'missing_variables' => $rendered['missing'],
        ]);

        return ['status' => 'queued', 'subject' => $subject];
    }

    public function audit(string $action, EmailTemplate $template, ?string $actorId, array $changes = []): void
    {
        try {
            ($this->auditLogService ?? app(AuditLogService::class))
                ->log($action, 'email_template', $template->id, $changes, $actorId);
        } catch (\Throwable $e) {
            Log::warning('EmailTemplate audit failed', ['action' => $action, 'error' => $e->getMessage()]);
        }
    }

    /** @return array{html: ?string, warnings: array<int,string>, errors: array<int,string>} */
    public function compileMjml(string $mjml): array
    {
        if ($this->mjmlRenderer->isEnabled()) {
            $result = $this->mjmlRenderer->render($mjml);
            if (! empty($result['html'])) {
                return ['html' => HtmlSanitizer::clean($result['html']), 'warnings' => [], 'errors' => []];
            }

            return ['html' => $this->compileMjmlFallback($mjml),
                'warnings' => ['MJML renderer unavailable; used fallback conversion.'],
                'errors' => $result['errors'] ?? []];
        }
        if (class_exists(\MjmlPHP\Mjml::class)) {
            try {
                $result = (new \MjmlPHP\Mjml())->toHtml($mjml);
                $html = is_object($result) && method_exists($result, 'html') ? $result->html() : (string) $result;
                if (trim(strip_tags($html)) !== '') {
                    return ['html' => HtmlSanitizer::clean($html), 'warnings' => [], 'errors' => []];
                }
            } catch (\Throwable $e) {
                Log::warning('MJML compilation failed, using fallback', ['error' => $e->getMessage()]);
            }
        }

        return ['html' => $this->compileMjmlFallback($mjml),
            'warnings' => ['MJML renderer disabled; used fallback conversion.'], 'errors' => []];
    }

    /** Attribute-preserving MJML -> HTML fallback. */
    public function compileMjmlFallback(string $mjml): string
    {
        $style = '';
        if (preg_match('#<mj-style[^>]*>(.*?)</mj-style>#is', $mjml, $m)) {
            $style = '<style>'.$m[1].'</style>';
        }
        $html = preg_replace('#<mj-head>.*?</mj-head>#is', '', $mjml) ?? $mjml;
        $attrsToStyle = function (string $attrs): string {
            $map = ['background-color', 'color', 'font-size', 'font-weight', 'font-family',
                'text-align', 'padding', 'padding-top', 'padding-bottom', 'padding-left',
                'padding-right', 'line-height', 'border-radius'];
            $styles = [];
            if (preg_match_all('/([a-z\-]+)\s*=\s*"([^"]*)"/i', $attrs, $m, PREG_SET_ORDER)) {
                foreach ($m as [, $name, $value]) {
                    $name = strtolower($name);
                    if ($name === 'align') {
                        $styles[] = 'text-align: '.$value;
                    } elseif (in_array($name, $map, true)) {
                        $styles[] = $name.': '.$value;
                    }
                }
            }

            return $styles ? ' style="'.htmlspecialchars(implode('; ', $styles), ENT_QUOTES).'"' : '';
        };
        $attr = fn (string $attrs, string $name): ?string =>
            preg_match('/'.preg_quote($name, '/').'\s*=\s*"([^"]*)"/i', $attrs, $m) ? $m[1] : null;

        $html = preg_replace_callback('#<mj-section([^>]*)>#i',
            fn ($m) => '<div style="margin:0 auto;max-width:600px"'.$attrsToStyle($m[1]).'>', $html) ?? $html;
        $html = preg_replace('#</mj-section>#i', '</div>', $html) ?? $html;
        $html = preg_replace_callback('#<mj-(column|text)([^>]*)>#i',
            fn ($m) => '<div'.$attrsToStyle($m[2]).'>', $html) ?? $html;
        $html = preg_replace('#</mj-(column|text)>#i', '</div>', $html) ?? $html;
        $html = preg_replace_callback('#<mj-button([^>]*)>(.*?)</mj-button>#is', function ($m) use ($attr) {
            $href = $attr($m[1], 'href') ?? '#';
            $bg = $attr($m[1], 'background-color') ?? '#6366f1';

            return '<a href="'.htmlspecialchars($href, ENT_QUOTES).'" style="display:inline-block;padding:10px 20px;background:'
                .htmlspecialchars($bg, ENT_QUOTES).';color:#ffffff;text-decoration:none;border-radius:5px">'.$m[2].'</a>';
        }, $html) ?? $html;
        $html = preg_replace_callback('#<mj-image([^>]*?)/?>#i', function ($m) use ($attr) {
            return '<img src="'.htmlspecialchars($attr($m[1], 'src') ?? '', ENT_QUOTES)
                .'" alt="'.htmlspecialchars($attr($m[1], 'alt') ?? '', ENT_QUOTES).'" style="max-width:100%">';
        }, $html) ?? $html;
        $html = preg_replace('#<mj-divider[^>]*/?>#i', '<hr>', $html) ?? $html;
        $html = preg_replace('#<mj-spacer[^>]*/?>#i', '<div style="height:20px"></div>', $html) ?? $html;
        $html = preg_replace('#<mj-raw[^>]*>(.*?)</mj-raw>#is', '$1', $html) ?? $html;
        $html = preg_replace('#</?mj-[a-z\-]+[^>]*>#i', '', $html) ?? $html;
        $html = preg_replace('#</?mj(ml|-body)[^>]*>#i', '', $html) ?? $html;

        return HtmlSanitizer::clean($style.trim($html));
    }
}
