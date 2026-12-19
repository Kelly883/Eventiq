<?php

namespace App\Features\EmailNotifications\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class EmailTemplateResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        $t = $this->resource;
        // Editor selection sync: content is exactly what the editor
        // should load for this template (MJML source wins), so
        // switching templates never shows the previous template's body.
        $content = $t->mjml_body ?: $t->html_body;

        return [
            'id' => $t->id,
            'name' => $t->name,
            'type' => $t->type,
            'key' => $t->type,
            'subject' => $t->subject,
            'fromName' => $t->from_name,
            'from_name' => $t->from_name,
            'fromEmail' => $t->from_email,
            'from_email' => $t->from_email,
            'htmlBody' => $t->html_body,
            'html_body' => $t->html_body,
            'mjmlBody' => $t->mjml_body,
            'mjml_body' => $t->mjml_body,
            'content' => $content,
            'variables' => $t->variables ?? [],
            'isActive' => (bool) $t->is_active,
            'is_active' => (bool) $t->is_active,
            'status' => $t->is_active ? 'active' : 'draft',
            'isSystemTemplate' => (bool) $t->is_system_template,
            'is_system_template' => (bool) $t->is_system_template,
            'publishedAt' => $t->published_at,
            'version' => $t->version,
            'category' => $t->category,
            'description' => $t->description,
            // Sanitized server-side; render in a sandboxed iframe.
            'previewHtml' => $t->preview_html ?? $t->html_body,
            'preview_html' => $t->preview_html ?? $t->html_body,
            'createdAt' => $t->created_at,
            'updatedAt' => $t->updated_at,
        ];
    }
}
