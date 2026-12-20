<?php

namespace App\Features\EmailNotifications\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;

class EmailTemplate extends Model
{
    use HasFactory, SoftDeletes;

    protected $fillable = [
        'name',
        'type',
        'subject',
        'from_name',
        'from_email',
        'html_body',
        'mjml_body',
        'variables',
        'is_active',
        'is_system_template',
        'published_at',
        'version',
        'category',
        'description',
        'preview_html',
    ];

    protected static function booted(): void
    {
        // One active template per type: activating a template
        // deactivates its siblings (DB partial unique index backstops).
        static::saving(function (self $template) {
            if ($template->is_active && ! $template->trashed()) {
                static::query()->where('type', $template->type)
                    ->where('is_active', true)->when($template->exists, fn ($q) => $q->where('id', '!=', $template->id))
                    ->update(['is_active' => false]);
            }
        });
    }

    protected $casts = [
        'is_active' => 'boolean',
        'is_system_template' => 'boolean',
        'published_at' => 'datetime',
        'variables' => 'array',
    ];

    /** @return string[] Variable names (non-string entries dropped). */
    public function getAvailableVariables(): array
    {
        return array_values(array_filter(
            is_array($this->variables) ? $this->variables : [],
            fn ($v) => is_string($v) && $v !== ''
        ));
    }

    public function isActive(): bool
    {
        return (bool) $this->is_active;
    }

    public function setHtmlBodyAttribute($value): void
    {
        $this->attributes['html_body'] = $value === null ? null : $this->sanitizeHtmlBody((string) $value);
        // Preview is always the sanitized body: the admin preview can
        // render it in a sandboxed iframe without a second code path.
        $this->attributes['preview_html'] = $this->attributes['html_body'];
    }

    public function sanitizeHtmlBody(string $html): string
    {
        return \App\Features\EmailNotifications\Services\HtmlSanitizer::clean($html);
    }

    /**
     * Render subject + HTML body separately with single-pass,
     * escaped substitution. Missing variables render empty.
     *
     * @return array{subject: string, html: string, missing: array<int,string>}
     */
    public function renderParts(array $data = []): array
    {
        $subject = \App\Features\EmailNotifications\Services\TemplateRenderer::render(
            (string) $this->subject, $data, escapeHtml: false);
        $body = \App\Features\EmailNotifications\Services\TemplateRenderer::render(
            (string) $this->html_body, $data, escapeHtml: true);

        return [
            'subject' => $subject['text'],
            'html' => $body['text'],
            'missing' => array_values(array_unique(array_merge($subject['missing'], $body['missing']))),
        ];
    }

    public function render(array $data = []): string
    {
        $parts = $this->renderParts($data);

        return $parts['subject'] . "\n\n" . $parts['html'];
    }

    public function validateVariables(): bool
    {
        if (!is_array($this->variables)) {
            return false;
        }

        foreach ($this->variables as $variable) {
            if (! is_string($variable) || ! preg_match('/^[a-zA-Z_][a-zA-Z0-9_.]*$/', $variable)) {
                return false;
            }
        }

        return true;
    }

    /**
     * Create a new factory instance for the model.
     */
    public static function newFactory()
    {
        return \Database\Factories\EmailTemplateFactory::new();
    }
}
