<?php

namespace App\Features\admin\Support;

use App\Features\admin\Models\AdminSettings;
use Illuminate\Support\Facades\Cache;

/**
 * Single read path for admin-managed platform settings.
 *
 * Every consumer (maintenance middleware, settlement commission,
 * fraud thresholds, notification master switches) reads through
 * here so a value changed in the admin console actually takes
 * effect, with a short cache that writes bust immediately.
 *
 * Fail-safe defaults: a missing table/row or an unreadable value
 * returns the caller's default — settings must never take the
 * platform down by being absent (the seeder is run manually).
 */
class PlatformSettings
{
    private const CACHE_PREFIX = 'platform_setting:';

    private const CACHE_TTL_SECONDS = 60;

    public static function get(string $key, mixed $default = null): mixed
    {
        try {
            // No hasTable pre-check (a query on every API request
            // via the maintenance middleware): a missing table
            // throws inside remember() and lands in the catch.
            $value = Cache::remember(
                self::CACHE_PREFIX.$key,
                self::CACHE_TTL_SECONDS,
                function () use ($key) {
                    $setting = AdminSettings::byKey($key)->first();

                    return $setting ? ['found' => true, 'value' => $setting->typedValue()] : ['found' => false];
                }
            );

            return ($value['found'] ?? false) ? $value['value'] : $default;
        } catch (\Throwable $e) {
            // Logged: silent DB errors here run on EVERY api
            // request (maintenance middleware) and hide primaries.
            \Illuminate\Support\Facades\Log::warning('platform_settings.read_failed', [
                'key' => $key,
                'error' => $e->getMessage(),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);

            return $default;
        }
    }

    public static function bool(string $key, bool $default = false): bool
    {
        $value = self::get($key, $default);

        return is_bool($value) ? $value : (filter_var($value, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) ?? $default);
    }

    public static function number(string $key, float $default): float
    {
        $value = self::get($key, $default);

        return is_numeric($value) ? (float) $value : $default;
    }

    public static function string(string $key, string $default): string
    {
        $value = self::get($key, $default);

        return is_string($value) && $value !== '' ? $value : $default;
    }

    /** Call after any write so consumers see the new value at once. */
    public static function forget(string $key): void
    {
        try {
            Cache::forget(self::CACHE_PREFIX.$key);
        } catch (\Throwable $e) {
            // Cache outage must not fail the write; TTL bounds
            // staleness. Logged: database cache writes are a
            // best-effort DB write on the request path.
            \Illuminate\Support\Facades\Log::warning('platform_settings.forget_failed', [
                'key' => $key,
                'error' => $e->getMessage(),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);
        }
    }

    public static function maintenanceMode(): bool
    {
        return self::bool('platform.maintenance_mode', false);
    }

    public static function defaultCurrency(): string
    {
        return strtoupper(self::string('payments.default_currency', 'NGN'));
    }

    /** Platform commission % used when a settlement policy sets none. */
    public static function commissionPercentage(): float
    {
        return max(0.0, min(100.0, self::number('payments.platform_commission_percentage', 10.0)));
    }

    public static function pushEnabled(): bool
    {
        return self::bool('notifications.push_enabled', true);
    }

    public static function emailEnabled(): bool
    {
        return self::bool('notifications.email_enabled', true);
    }
}
