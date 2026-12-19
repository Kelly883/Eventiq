<?php

namespace App\Features\Notifications\Services;

use App\Features\Notifications\Models\InboxNotification;
use App\Features\PushNotifications\Jobs\SendPushNotificationJob;
use App\Features\PushNotifications\Models\DeliveryPreferences;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Single writer for the notifications inbox + push fan-out.
 *
 * Preference model (attendee contract keys, stored on
 * delivery_preferences):
 *   category ticket_updates  -> email_ticket_updates  / push_order_confirmation (+ push_checkin_alert)
 *   category event_reminders -> email_event_reminders / push_event_reminder
 *   category marketing       -> email_marketing       / push_promotional_offers
 *   category fraud_review / general -> no attendee toggle (organizer/system)
 *
 * Behaviour choices (documented for the frontend contract):
 *  - Inbox row is created unless BOTH channels of the category are
 *    off (the user opted out of the category entirely). Turning off
 *    only email (e.g. email_ticket_updates) still creates the inbox
 *    row for an order confirmation; it only stops the email.
 *  - Push is additionally gated by push_notifications_enabled
 *    (master) + the category push toggle, enforced again inside
 *    PushNotificationService::sendToUser. Enabling any push
 *    category in the preference endpoints re-enables the master
 *    switch, so a stale master=false cannot trap the user.
 *  - Email is NOT sent here; existing mailables are gated at their
 *    call sites via emailAllowed() so each mail keeps its template.
 *  - data.url deep links are allowlisted to internal paths only;
 *    anything else is dropped, never stored.
 *  - dedupe_key makes writers idempotent (unique user+dedupe).
 */
class InboxNotificationService
{
    /** category => [email column, push column(s), push job type] */
    private const CATEGORIES = [
        'ticket_updates' => ['email_ticket_updates', ['push_order_confirmation'], 'order_confirmation'],
        'checkin' => ['email_ticket_updates', ['push_checkin_alert'], 'checkin_alert'],
        'event_reminders' => ['email_event_reminders', ['push_event_reminder'], 'event_reminder'],
        'marketing' => ['email_marketing', ['push_promotional_offers'], 'promotional_offers'],
    ];

    private const EMAIL_DEFAULTS = [
        'email_ticket_updates' => true,
        'email_event_reminders' => true,
        'email_marketing' => false,
    ];

    /** Internal path prefixes a notification may deep-link to. */
    private const URL_ALLOWLIST = [
        '/events/', '/my-tickets', '/tickets/', '/orders/', '/users/me',
        '/organizer/', '/venue/', '/admin/', '/favorites', '/notifications',
        '/dashboard', '/checkout',
    ];

    public static function sanitizeUrl(?string $url): ?string
    {
        if ($url === null || $url === '') {
            return null;
        }
        // Internal absolute paths only: no scheme, no protocol-relative
        // //host, no backslash tricks, no whitespace/control chars.
        if (! str_starts_with($url, '/') || str_starts_with($url, '//')
            || str_contains($url, '\\') || preg_match('/\s/', $url)) {
            return null;
        }
        foreach (self::URL_ALLOWLIST as $prefix) {
            if ($url === rtrim($prefix, '/') || str_starts_with($url, $prefix)) {
                return $url;
            }
        }

        return null;
    }

    /**
     * Create the inbox row (unless opted out / duplicate) and queue
     * the push. Returns the row, the existing duplicate, or null
     * when suppressed. Never throws into the caller's flow.
     */
    public function notify(
        ?string $userId,
        string $type,
        string $title,
        ?string $body = null,
        array $data = [],
        ?string $dedupeKey = null,
        string $category = 'ticket_updates',
        bool $push = true,
    ): ?InboxNotification {
        if (! $userId || ! Schema::hasTable('notifications')) {
            return null;
        }

        try {
            if (array_key_exists('url', $data)) {
                $data['url'] = self::sanitizeUrl(is_string($data['url']) ? $data['url'] : null);
                if ($data['url'] === null) {
                    unset($data['url']);
                }
            }

            $prefs = $this->preferences($userId);
            if ($prefs && $this->categoryFullyOff($prefs, $category)) {
                return null;
            }

            if ($dedupeKey !== null) {
                $existing = InboxNotification::where('user_id', $userId)
                    ->where('dedupe_key', $dedupeKey)->first();
                if ($existing) {
                    return $existing;
                }
            }

            try {
                $notification = InboxNotification::create([
                    'user_id' => $userId,
                    'type' => $type,
                    'title' => $title,
                    'body' => $body,
                    'data' => $data === [] ? null : $data,
                    'dedupe_key' => $dedupeKey,
                ]);
            } catch (\Illuminate\Database\UniqueConstraintViolationException) {
                return InboxNotification::where('user_id', $userId)
                    ->where('dedupe_key', $dedupeKey)->first();
            }

            if ($push) {
                $pushType = self::CATEGORIES[$category][2] ?? null;
                if ($pushType !== null) {
                    SendPushNotificationJob::dispatch(
                        $userId, $title, (string) $body,
                        array_map(fn ($v) => is_scalar($v) ? (string) $v : json_encode($v), array_filter($data, fn ($v) => $v !== null)),
                        $pushType,
                    );
                }
            }

            return $notification;
        } catch (\Throwable $e) {
            Log::warning('InboxNotificationService::notify failed', [
                'user_id' => $userId, 'type' => $type, 'error' => $e->getMessage(),
            ]);

            return null;
        }
    }

    /** Gate for existing email senders. Unknown category = allowed. */
    public function emailAllowed(?string $userId, string $category = 'ticket_updates'): bool
    {
        if (! $userId || ! isset(self::CATEGORIES[$category])) {
            return true;
        }
        $column = self::CATEGORIES[$category][0];
        if (! Schema::hasColumn('delivery_preferences', $column)) {
            return true;
        }
        $prefs = $this->preferences($userId);
        if (! $prefs) {
            return self::EMAIL_DEFAULTS[$column] ?? true;
        }
        $value = $prefs->getAttribute($column);

        return $value === null ? (self::EMAIL_DEFAULTS[$column] ?? true) : (bool) $value;
    }

    private function preferences(string $userId): ?DeliveryPreferences
    {
        if (! Schema::hasTable('delivery_preferences')) {
            return null;
        }

        return DeliveryPreferences::where('user_id', $userId)->first();
    }

    private function categoryFullyOff(DeliveryPreferences $prefs, string $category): bool
    {
        if (! isset(self::CATEGORIES[$category])) {
            return false; // fraud_review / general: always inbox
        }
        [$emailColumn, $pushColumns] = self::CATEGORIES[$category];

        $emailOff = false;
        if (Schema::hasColumn('delivery_preferences', $emailColumn)) {
            $value = $prefs->getAttribute($emailColumn);
            $emailOff = ! ($value === null ? (self::EMAIL_DEFAULTS[$emailColumn] ?? true) : (bool) $value);
        }
        $pushOff = ! $prefs->push_notifications_enabled
            || collect($pushColumns)->every(fn ($c) => ! $prefs->getAttribute($c));

        return $emailOff && $pushOff;
    }
}
