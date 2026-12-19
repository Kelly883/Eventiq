<?php

namespace App\Mail\Concerns;

use App\Features\EmailNotifications\Services\TemplateResolver;

/**
 * If an active DB email template exists for $type, apply its rendered
 * subject/HTML/from to this mailable and return true. Otherwise return
 * false and the caller builds its hardcoded fallback body.
 */
trait AppliesDbTemplate
{
    protected function applyDbTemplate(string $type, array $variables, array $required = []): bool
    {
        try {
            $rendered = TemplateResolver::renderEmail($type, $variables, $required);
        } catch (\Throwable) {
            return false; // template lookup must never break mail
        }
        if (! $rendered) {
            return false;
        }
        $this->subject($rendered['subject'])->html($rendered['html']);
        if (! empty($rendered['from_email'])) {
            $this->from($rendered['from_email'], $rendered['from_name'] ?: null);
        }

        return true;
    }
}
