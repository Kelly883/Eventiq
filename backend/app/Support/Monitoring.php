<?php

namespace App\Support;

use Illuminate\Support\Facades\Log;

/**
 * PRD 302/309 error monitoring — env-gated, optional-dependency Sentry.
 *
 * Honest contract (no fake reporting):
 * - Without SENTRY_DSN (config/monitoring.php) every call is a no-op
 *   returning false. Nothing is queued or claimed to be logged.
 * - With a DSN but without the sentry/sentry-laravel package installed,
 *   we log one warning and return false (owner step: install the
 *   package, then set SENTRY_DSN). The app never hard-depends on it.
 * - With both, exceptions go to Sentry via its global capture helper.
 */
class Monitoring
{
    private static bool $warnedMissingPackage = false;

    public static function configured(): bool
    {
        $dsn = config('monitoring.sentry_dsn');

        return is_string($dsn) && trim($dsn) !== '';
    }

    public static function active(): bool
    {
        return self::configured() && function_exists('\\Sentry\\captureException');
    }

    /**
     * Report an exception. Returns true only when it was actually
     * handed to Sentry; false when monitoring is disabled/absent.
     */
    public static function captureException(\Throwable $e, array $context = []): bool
    {
        if (! self::configured()) {
            return false;
        }
        if (! function_exists('\\Sentry\\captureException')) {
            if (! self::$warnedMissingPackage) {
                self::$warnedMissingPackage = true;
                Log::warning('monitoring: SENTRY_DSN is set but sentry/sentry-laravel is not installed — error reporting is DISABLED.');
            }

            return false;
        }

        \Sentry\captureException($e);

        return true;
    }

    /** Test seam: reset the warn-once flag. */
    public static function resetForTests(): void
    {
        self::$warnedMissingPackage = false;
    }
}
