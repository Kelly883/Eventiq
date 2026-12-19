<?php

namespace App\Features\PushNotifications\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Log;

class PushNotificationTemplate extends Model
{
    use HasFactory, \Illuminate\Database\Eloquent\Concerns\HasUuids, \Illuminate\Database\Eloquent\SoftDeletes;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'name',
        'type',
        'title',
        'body',
        'variables',
        'is_active',
        'is_system_template',
        'priority',
        'badge',
        'sound',
        'click_action',
        'collapse_key',
    ];

    protected $casts = [
        'is_active' => 'boolean',
        'is_system_template' => 'boolean',
        'variables' => 'array',
        'badge' => 'integer',
    ];

    protected static function booted(): void
    {
        static::saving(function (self $template) {
            if ($template->is_active && ! $template->trashed()) {
                static::query()->where('type', $template->type)
                    ->where('is_active', true)->when($template->exists, fn ($q) => $q->where('id', '!=', $template->id))
                    ->update(['is_active' => false]);
            }
        });
    }

    public static function newFactory()
    {
        return \Database\Factories\PushNotificationTemplateFactory::new();
    }

    public function scopeActive($query)
    {
        return $query->where('is_active', true);
    }

    /**
     * Render title and body as a single "Title: Body" string.
     *
     * Kept for backwards compatibility; prefer renderParts() when the
     * caller needs the title and body separately (e.g. sending a push).
     */
    public function render(array $variables = []): string
    {
        $parts = $this->renderParts($variables);

        return trim($parts['title']) . ': ' . trim($parts['body']);
    }

    /**
     * Render title and body separately.
     *
     * Placeholder syntax: {{key}}, {{ key }} (whitespace tolerated) and
     * {{key:default}} (default used when the variable is missing or null;
     * the default may itself contain colons/spaces).
     *
     * Values may be supplied flat with dotted keys
     * (['user.name' => 'John']) or nested (['user' => ['name' => 'John']]);
     * an exact flat key wins over the nested lookup.
     *
     * Substitution is single-pass: a value that itself contains
     * "{{event.title}}" is inserted literally, never re-substituted.
     * Missing variables render as their default or an empty string —
     * a literal "{{...}}" must never reach a user's device — and are
     * logged. Non-scalar values (arrays/objects) render as the
     * default/empty string and are logged instead of crashing.
     * Values are NOT HTML-escaped: push notifications are plain text.
     *
     * @return array{title: string, body: string}
     */
    public function renderParts(array $variables = []): array
    {
        $missing = [];

        $title = $this->substitute((string) $this->title, $variables, $missing);
        $body = $this->substitute((string) $this->body, $variables, $missing);

        if ($missing !== []) {
            Log::warning('PushNotificationTemplate: missing variables rendered as default/empty', [
                'template_id' => $this->id,
                'template_name' => $this->name,
                'missing' => array_values(array_unique($missing)),
            ]);
        }

        return ['title' => $title, 'body' => $body];
    }

    /**
     * @param  array<int, string>  $missing  Collected missing variable names (by reference).
     */
    private function substitute(string $text, array $variables, array &$missing): string
    {
        $result = preg_replace_callback(
            '/\{\{\s*([A-Za-z0-9_.\-]+)\s*(?::([^}]*))?\}\}/',
            function (array $matches) use ($variables, &$missing): string {
                $key = $matches[1];
                $default = isset($matches[2]) ? rtrim($matches[2]) : null;

                if (array_key_exists($key, $variables)) {
                    $value = $variables[$key];
                } elseif (Arr::has($variables, $key)) {
                    $value = Arr::get($variables, $key);
                } else {
                    $missing[] = $key;

                    return $default ?? '';
                }

                if ($value === null) {
                    $missing[] = $key;

                    return $default ?? '';
                }

                if (is_bool($value)) {
                    return $value ? 'true' : 'false';
                }

                if (is_scalar($value)) {
                    return (string) $value;
                }

                // Arrays/objects cannot be rendered into a push message.
                Log::warning('PushNotificationTemplate: non-scalar value for variable, rendering default/empty', [
                    'template_id' => $this->id,
                    'variable' => $key,
                    'type' => get_debug_type($value),
                ]);
                $missing[] = $key;

                return $default ?? '';
            },
            $text
        );

        return $result ?? $text;
    }
}
