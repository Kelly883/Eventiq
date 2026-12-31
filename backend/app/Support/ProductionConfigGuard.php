<?php

namespace App\Support;

use Illuminate\Support\Facades\Log;

/**
 * Audit 2026-12-30 #74/#75 residual guard.
 *
 * Config defaults are safe (LOG_LEVEL info, production mailer
 * smtp), but an explicitly-set production env can still re-open
 * both findings: MAIL_MAILER=log writes password-reset links into
 * log files, LOG_LEVEL=debug persists verbose operational detail.
 * Rather than crash the deploy, enforce() overrides those two
 * values in production and logs a critical, content-free warning
 * so the misconfiguration is visible in the (now safe) logs.
 * Local/testing/staging are untouched.
 */
final class ProductionConfigGuard
{
    /** @return array<int,string> overrides applied, for tests/reporting */
    public static function enforce(): array
    {
        if (config('app.env') !== 'production') {
            return [];
        }
        $applied = [];

        $mailer = (string) config('mail.default', '');
        if (in_array($mailer, ['log', 'array'], true)) {
            config(['mail.default' => 'smtp']);
            $applied[] = "mail.default {$mailer}->smtp";
        }

        foreach ((array) config('logging.channels', []) as $name => $channel) {
            if (($channel['level'] ?? null) === 'debug') {
                config(["logging.channels.{$name}.level" => 'info']);
                $applied[] = "logging.channels.{$name}.level debug->info";
            }
        }

        if ($applied) {
            Log::critical('Unsafe production config overridden (audit #74/#75): '
                .implode(', ', $applied)
                .'. Fix the deployment env (MAIL_MAILER=smtp, LOG_LEVEL=warning).');
        }

        return $applied;
    }
}
