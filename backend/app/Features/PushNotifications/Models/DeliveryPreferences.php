<?php

namespace App\Features\PushNotifications\Models;

use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Database\UniqueConstraintViolationException;

class DeliveryPreferences extends Model
{
    use HasFactory, SoftDeletes;

    protected $table = 'delivery_preferences';

    /**
     * Canonical push notification types, mapped to their preference
     * columns ('push_' . type).
     */
    public const TYPES = [
        'order_confirmation',
        'event_reminder',
        'checkin_alert',
        'promotional_offers',
    ];

    /**
     * Aliases seen in template types / callers, mapped to canonical types.
     */
    private const TYPE_ALIASES = [
        'promotional' => 'promotional_offers',
        'promotion' => 'promotional_offers',
        'offers' => 'promotional_offers',
        'check_in_alert' => 'checkin_alert',
        'checkin' => 'checkin_alert',
        'check_in' => 'checkin_alert',
        'order' => 'order_confirmation',
        'reminder' => 'event_reminder',
    ];

    protected $fillable = [
        'user_id',
        'push_notifications_enabled',
        'push_order_confirmation',
        'push_event_reminder',
        'push_checkin_alert',
        'push_promotional_offers',
        'email_ticket_updates',
        'email_event_reminders',
        'email_marketing',
        // Columns that already exist on delivery_preferences but were
        // never wired into this model (quiet hours / daily cap).
        'quiet_hours_start',
        'quiet_hours_end',
        'max_daily_notifications',
        'timezone',
    ];

    protected $casts = [
        'push_notifications_enabled' => 'boolean',
        'push_order_confirmation' => 'boolean',
        'push_event_reminder' => 'boolean',
        'push_checkin_alert' => 'boolean',
        'push_promotional_offers' => 'boolean',
        'email_ticket_updates' => 'boolean',
        'email_event_reminders' => 'boolean',
        'email_marketing' => 'boolean',
        'max_daily_notifications' => 'integer',
    ];

    public static function newFactory()
    {
        return \Database\Factories\DeliveryPreferencesFactory::new();
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /**
     * Normalize a caller-supplied type ('push_order_confirmation',
     * 'promotional', 'check_in_alert', ...) to a canonical type, or
     * null when it is not a known push type.
     */
    public static function normalizeType(?string $type): ?string
    {
        if ($type === null || trim($type) === '') {
            return null;
        }

        $normalized = strtolower(trim($type));
        if (str_starts_with($normalized, 'push_')) {
            $normalized = substr($normalized, 5);
        }
        $normalized = self::TYPE_ALIASES[$normalized] ?? $normalized;

        return in_array($normalized, self::TYPES, true) ? $normalized : null;
    }

    public function isNotificationTypeEnabled(string $type): bool
    {
        $canonical = self::normalizeType($type);
        if ($canonical === null) {
            return false;
        }

        return (bool) $this->push_notifications_enabled
            && (bool) $this->{'push_' . $canonical};
    }

    /**
     * Whether $now (default: current time) falls inside the user's
     * quiet-hours window, interpreted in the preferences timezone.
     * Handles overnight windows (e.g. 22:00-07:00). A window with
     * equal start/end, or either bound missing, means no quiet hours.
     */
    public function isInQuietHours(?CarbonInterface $now = null): bool
    {
        $start = $this->quiet_hours_start;
        $end = $this->quiet_hours_end;

        if (empty($start) || empty($end)) {
            return false;
        }

        $start = substr((string) $start, 0, 5);
        $end = substr((string) $end, 0, 5);
        if ($start === $end) {
            return false;
        }

        $timezone = $this->timezone ?: 'UTC';
        try {
            $local = CarbonImmutable::instance($now ?? now())->setTimezone($timezone);
        } catch (\Throwable) {
            $local = CarbonImmutable::instance($now ?? now())->setTimezone('UTC');
        }
        $time = $local->format('H:i');

        if ($start < $end) {
            return $time >= $start && $time < $end;
        }

        // Overnight window, e.g. 22:00 -> 07:00.
        return $time >= $start || $time < $end;
    }

    /**
     * Number of pushes already sent to this user today (preferences
     * timezone day), per push_notification_history.
     */
    public function sentTodayCount(?CarbonInterface $now = null): int
    {
        $timezone = $this->timezone ?: 'UTC';
        try {
            $startOfDay = CarbonImmutable::instance($now ?? now())
                ->setTimezone($timezone)
                ->startOfDay();
        } catch (\Throwable) {
            $startOfDay = CarbonImmutable::instance($now ?? now())
                ->setTimezone('UTC')
                ->startOfDay();
        }

        return PushNotificationHistory::query()
            ->where('user_id', $this->user_id)
            ->where('status', 'sent')
            ->where('sent_at', '>=', $startOfDay->setTimezone(config('app.timezone', 'UTC')))
            ->count();
    }

    /**
     * Remaining daily allowance, or null when no cap applies.
     * A max_daily_notifications of 0 means "send none".
     */
    public function remainingDailyAllowance(?CarbonInterface $now = null): ?int
    {
        if ($this->max_daily_notifications === null) {
            return null;
        }

        return max(0, (int) $this->max_daily_notifications - $this->sentTodayCount($now));
    }

    /**
     * Gate check for sending a push to this user.
     *
     * Returns null when the send may proceed, or a machine-readable
     * skip reason: 'preferences_disabled', 'type_disabled',
     * 'quiet_hours' or 'daily_cap'.
     *
     * An unknown/null $type enforces the master switch, quiet hours
     * and the daily cap, but no per-type toggle (there is no toggle
     * to check). Known types additionally require their toggle.
     */
    public function pushSkipReason(?string $type = null, ?CarbonInterface $now = null): ?string
    {
        if (! $this->push_notifications_enabled) {
            return 'preferences_disabled';
        }

        $canonical = self::normalizeType($type);
        if ($canonical !== null && ! $this->{'push_' . $canonical}) {
            return 'type_disabled';
        }

        if ($this->isInQuietHours($now)) {
            return 'quiet_hours';
        }

        $remaining = $this->remainingDailyAllowance($now);
        if ($remaining !== null && $remaining <= 0) {
            return 'daily_cap';
        }

        return null;
    }

    /**
     * Fetch the user's preferences, creating them on first access.
     *
     * Restore-and-reuse policy: a soft-deleted row is restored (with
     * its previous settings) instead of colliding with the unique
     * user_id index, which previously made firstOrCreate throw a
     * UniqueConstraintViolationException (500) after a delete.
     */
    public static function firstOrCreateForUser(string $userId): static
    {
        $preferences = static::withTrashed()->where('user_id', $userId)->first();

        if ($preferences) {
            if ($preferences->trashed()) {
                $preferences->restore();
            }

            return $preferences;
        }

        try {
            $defaults = [
                'user_id' => $userId,
                'push_notifications_enabled' => true,
                'push_order_confirmation' => true,
                'push_event_reminder' => true,
                'push_checkin_alert' => true,
                'push_promotional_offers' => false,
            ];
            // Email toggles arrive with 2026_12_18_000005; only set
            // them when the columns exist.
            foreach (['email_ticket_updates' => true, 'email_event_reminders' => true, 'email_marketing' => false] as $col => $val) {
                if (\Illuminate\Support\Facades\Schema::hasColumn('delivery_preferences', $col)) {
                    $defaults[$col] = $val;
                }
            }

            return static::create($defaults);
        } catch (UniqueConstraintViolationException) {
            // Concurrent create won the race; reuse (restoring if needed).
            $preferences = static::withTrashed()->where('user_id', $userId)->firstOrFail();
            if ($preferences->trashed()) {
                $preferences->restore();
            }

            return $preferences;
        }
    }
}
