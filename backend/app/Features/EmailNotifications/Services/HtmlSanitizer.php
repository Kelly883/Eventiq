<?php

namespace App\Features\EmailNotifications\Services;

/**
 * Server-side allowlist sanitizer for admin-authored email HTML.
 *
 * Admin templates are rendered into real mail and into the admin
 * preview (iframe srcdoc), so stored HTML must never carry script,
 * event handlers, javascript:/data: URLs, forms, or CSS expressions —
 * while legitimate email markup (tables, inline styles, links,
 * images, {{placeholders}}) survives. The previous regex sanitizer
 * stripped every style/href/src attribute, which broke every link,
 * image and styled layout an admin saved.
 */
class HtmlSanitizer
{
    private const ALLOWED_TAGS = [
        'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'cite', 'code',
        'col', 'colgroup', 'dd', 'del', 'div', 'dl', 'dt', 'em', 'h1',
        'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd',
        'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'small',
        'span', 'strike', 'strong', 'sub', 'sup', 'table', 'tbody',
        'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'var',
        // Full-document email shells (MJML output).
        'html', 'head', 'body', 'title', 'meta', 'style',
    ];

    /** Tags removed together with their contents. */
    private const DROP_WITH_CONTENTS = [
        'script', 'iframe', 'object', 'embed', 'form', 'input',
        'button', 'select', 'textarea', 'link', 'base', 'svg', 'math',
        'video', 'audio', 'source', 'canvas', 'noscript', 'template',
    ];

    private const ALLOWED_ATTRS = [
        '*' => ['class', 'title', 'lang', 'dir', 'align', 'valign', 'style'],
        'a' => ['href', 'target', 'rel'],
        'img' => ['src', 'alt', 'width', 'height'],
        'table' => ['width', 'cellpadding', 'cellspacing', 'border', 'bgcolor', 'role'],
        'td' => ['width', 'height', 'colspan', 'rowspan', 'bgcolor'],
        'th' => ['width', 'height', 'colspan', 'rowspan', 'bgcolor', 'scope'],
        'col' => ['width', 'span'],
        'div' => ['bgcolor'],
        'meta' => ['charset', 'name', 'content'],
        'html' => ['xmlns'],
        'body' => ['bgcolor'],
    ];

    public static function clean(?string $html): string
    {
        $html = (string) $html;
        if (trim($html) === '') {
            return '';
        }

        // Strip dangerous blocks before DOM parsing too, so malformed
        // nesting cannot smuggle them past the tree walk.
        $html = preg_replace(
            '#<(script|iframe|object|embed|form|svg|math|template|noscript)\b[^>]*>.*?</\1\s*>#is',
            '',
            $html
        ) ?? $html;

        $previous = libxml_use_internal_errors(true);
        $dom = new \DOMDocument('1.0', 'UTF-8');
        $isDocument = (bool) preg_match('/<\s*(html|body)\b/i', $html);
        $source = $isDocument
            ? $html
            : '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>'.$html.'</body></html>';
        $dom->loadHTML($source, LIBXML_HTML_NODEFDTD | LIBXML_NOERROR | LIBXML_NOWARNING);
        libxml_clear_errors();
        libxml_use_internal_errors($previous);

        self::walk($dom);

        if ($isDocument) {
            $out = $dom->saveHTML() ?: '';

            return trim(preg_replace('/^<!DOCTYPE[^>]*>/i', '', $out) ?? $out);
        }

        $body = $dom->getElementsByTagName('body')->item(0);
        if (! $body) {
            return '';
        }
        $out = '';
        foreach ($body->childNodes as $child) {
            $out .= $dom->saveHTML($child);
        }

        return trim($out);
    }

    private static function walk(\DOMNode $node): void
    {
        // Snapshot: we mutate while walking.
        $children = [];
        foreach ($node->childNodes ?? [] as $child) {
            $children[] = $child;
        }
        foreach ($children as $child) {
            if ($child->nodeType === XML_COMMENT_NODE || $child->nodeType === XML_PI_NODE) {
                $node->removeChild($child);
                continue;
            }
            if ($child->nodeType !== XML_ELEMENT_NODE) {
                continue;
            }
            $tag = strtolower($child->nodeName);
            if (in_array($tag, self::DROP_WITH_CONTENTS, true)) {
                $node->removeChild($child);
                continue;
            }
            if (! in_array($tag, self::ALLOWED_TAGS, true)) {
                // Unwrap unknown tags, keep their (sanitized) children.
                self::walk($child);
                while ($child->firstChild) {
                    $node->insertBefore($child->firstChild, $child);
                }
                $node->removeChild($child);
                continue;
            }
            if ($tag === 'style') {
                $child->textContent = self::cleanCss($child->textContent);
            }
            self::cleanAttributes($child, $tag);
            self::walk($child);
        }
    }

    private static function cleanAttributes(\DOMElement $element, string $tag): void
    {
        $allowed = array_merge(self::ALLOWED_ATTRS['*'], self::ALLOWED_ATTRS[$tag] ?? []);
        $remove = [];
        foreach ($element->attributes ?? [] as $attr) {
            $name = strtolower($attr->nodeName);
            if (str_starts_with($name, 'on') || ! in_array($name, $allowed, true)) {
                $remove[] = $attr->nodeName;
                continue;
            }
            $value = $attr->nodeValue;
            if ($name === 'href' || $name === 'src') {
                if (! self::isSafeUrl($value, $name === 'src')) {
                    $remove[] = $attr->nodeName;
                }
            } elseif ($name === 'style') {
                $clean = self::cleanStyleAttribute($value);
                if ($clean === '') {
                    $remove[] = $attr->nodeName;
                } else {
                    $element->setAttribute('style', $clean);
                }
            } elseif ($name === 'target') {
                if (! in_array($value, ['_blank', '_self'], true)) {
                    $remove[] = $attr->nodeName;
                } elseif ($value === '_blank') {
                    $element->setAttribute('rel', 'noopener noreferrer');
                }
            }
        }
        foreach ($remove as $name) {
            $element->removeAttribute($name);
        }
    }

    public static function isSafeUrl(string $url, bool $isImage = false): bool
    {
        $trimmed = trim($url);
        if ($trimmed === '') {
            return false;
        }
        // Template placeholders are substituted (and escaped) at render.
        if (str_contains($trimmed, '{{')) {
            return ! preg_match('/^\s*(javascript|data|vbscript)\s*:/i', $trimmed);
        }
        // Control chars / whitespace inside the scheme are a classic
        // javascript: smuggling vector.
        $compact = preg_replace('/[\x00-\x20]+/', '', $trimmed) ?? $trimmed;
        if (preg_match('/^(javascript|vbscript|data|file|blob):/i', $compact)) {
            return $isImage && (bool) preg_match('/^data:image\/(png|jpe?g|gif|webp);base64,/i', $compact);
        }
        if (preg_match('#^(https?:|mailto:|tel:)#i', $compact)) {
            return true;
        }
        // Relative / root-relative / fragment links only; no
        // protocol-relative //host.
        return (bool) preg_match('#^(/[^/]|\#|\./|\../|[A-Za-z0-9._~-])#', $compact);
    }

    private static function cleanStyleAttribute(string $style): string
    {
        $kept = [];
        foreach (explode(';', $style) as $declaration) {
            if (! str_contains($declaration, ':')) {
                continue;
            }
            [$property, $value] = array_map('trim', explode(':', $declaration, 2));
            if (! preg_match('/^[a-z-]+$/i', $property)) {
                continue;
            }
            if (preg_match('/(expression|javascript:|vbscript:|-moz-binding|behavior\s*:)/i', $value)) {
                continue;
            }
            if (preg_match('/url\s*\(/i', $value)
                && ! preg_match('/url\s*\(\s*[\'"]?https?:/i', $value)) {
                continue;
            }
            $kept[] = strtolower($property).': '.$value;
        }

        return implode('; ', $kept);
    }

    private static function cleanCss(string $css): string
    {
        $css = preg_replace('/@import[^;]+;/i', '', $css) ?? $css;
        $css = preg_replace('/(expression|javascript:|vbscript:|-moz-binding|behavior\s*:)/i', '', $css) ?? $css;
        // Only https url() references survive in stylesheets.
        $css = preg_replace('/url\s*\(\s*[\'"]?(?!https?:)[^)]*\)/i', 'none', $css) ?? $css;

        return $css;
    }

    /**
     * PRD 276: sanitize MJML source before storage. The compiled
     * html_body is allowlist-cleaned, but mjml_body round-trips to
     * the editor and to the MJML renderer, so dangerous blocks
     * (script/iframe/form/svg/… incl. inside <mj-raw>), on* event
     * handlers, and javascript:/data:/vbscript: href/src values
     * must not persist. Legitimate MJML tags, attributes, mj-style
     * CSS and {{placeholders}} are preserved verbatim.
     */
    public static function cleanMjml(?string $mjml): string
    {
        $mjml = (string) $mjml;
        if (trim($mjml) === '') {
            return $mjml;
        }
        $drop = implode('|', self::DROP_WITH_CONTENTS);
        // Paired dangerous blocks, then any stray opening/closing tags.
        $mjml = preg_replace('#<('.$drop.')\b[^>]*>.*?</\1\s*>#is', '', $mjml) ?? $mjml;
        $mjml = preg_replace('#</?('.$drop.')\b[^>]*>#is', '', $mjml) ?? $mjml;
        // Event-handler attributes (quoted or bare).
        $mjml = preg_replace('/\son[a-z]+\s*=\s*("[^"]*"|\'[^\']*\'|[^\s>]+)/i', '', $mjml) ?? $mjml;
        // Dangerous URL schemes in href/src (whitespace/control-char
        // smuggling included); placeholder URLs are left alone.
        $mjml = preg_replace_callback(
            '/\b(href|src)\s*=\s*("([^"]*)"|\'([^\']*)\')/i',
            function (array $m): string {
                $value = $m[3] !== '' ? $m[3] : ($m[4] ?? '');
                if (str_contains($value, '{{')) {
                    return $m[0];
                }
                $compact = preg_replace('/[\x00-\x20]+/', '', trim($value)) ?? $value;

                return preg_match('/^(javascript|vbscript|data|file|blob):/i', $compact)
                    ? $m[1].'="#"'
                    : $m[0];
            },
            $mjml
        ) ?? $mjml;

        return $mjml;
    }

    /** Header-safe single line: no CR/LF (header injection guard). */
    public static function headerLine(?string $value): string
    {
        return trim(preg_replace('/[\r\n]+/', ' ', (string) $value) ?? '');
    }
}
