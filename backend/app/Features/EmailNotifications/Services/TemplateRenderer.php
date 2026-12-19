<?php

namespace App\Features\EmailNotifications\Services;

use Illuminate\Support\Arr;

/**
 * Single-pass {{placeholder}} substitution shared by email rendering.
 * Values may be flat dotted keys or nested arrays. HTML bodies escape
 * substituted values; subjects are plain text with CR/LF stripped
 * (header-injection guard). Missing variables render empty — a literal
 * {{...}} must never reach a recipient — and are reported to the caller.
 */
class TemplateRenderer
{
    /** @return array<int,string> placeholder keys used in $text */
    public static function placeholders(string $text): array
    {
        preg_match_all('/\{\{\s*([A-Za-z0-9_.\-]+)\s*(?::[^}]*)?\}\}/', $text, $m);

        return array_values(array_unique($m[1]));
    }

    /**
     * @return array{text:string, missing:array<int,string>}
     */
    public static function render(string $text, array $variables, bool $escapeHtml = true): array
    {
        $missing = [];
        $result = preg_replace_callback(
            '/\{\{\s*([A-Za-z0-9_.\-]+)\s*(?::([^}]*))?\}\}/',
            function (array $matches) use ($variables, $escapeHtml, &$missing): string {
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
                if ($value === null || ! is_scalar($value)) {
                    $missing[] = $key;

                    return $default ?? '';
                }
                $string = is_bool($value) ? ($value ? 'true' : 'false') : (string) $value;

                return $escapeHtml
                    ? htmlspecialchars($string, ENT_QUOTES, 'UTF-8')
                    : HtmlSanitizer::headerLine($string);
            },
            $text
        );

        return ['text' => $result ?? $text, 'missing' => array_values(array_unique($missing))];
    }
}
