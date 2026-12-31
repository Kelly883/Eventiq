<?php

namespace App\Features\PushNotifications\Services;

use App\Features\OfflineSync\Services\OfflineSyncEngine;
use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Models\PushNotificationHistory;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use Kreait\Firebase\Contract\Messaging;
use Kreait\Firebase\Messaging\CloudMessage;
use Kreait\Firebase\Messaging\Notification as FirebaseNotification;

class PushNotificationService
{
    /**
     * Why the most recent sendToToken() call was skipped due to user
     * preferences ('preferences_disabled', 'type_disabled',
     * 'quiet_hours', 'daily_cap'), or null when it was not skipped.
     * sendToToken() keeps its bool return for backwards compatibility;
     * sendToUser() reports skips distinctly in its result array.
     */
    public ?string $lastSkipReason = null;

    /** Finding #61: hard per-user device / fan-out cap. */
    public const MAX_DEVICES_PER_USER = 10;

    public function __construct(private ?Messaging $messaging)
    {
    }

    public function isConfigured(): bool
    {
        return $this->messaging !== null;
    }

    /**
     * Send a push to a single device token.
     *
     * When the token belongs to a known device/user, the user's
     * DeliveryPreferences are enforced (master switch, per-$type
     * toggle, quiet hours, daily cap) unless $bypassPreferences is
     * set. Unknown tokens have no user, so no preferences apply; the
     * history row is recorded with a null user_id.
     *
     * History recording is failure-safe: a history-write failure is
     * logged and never masks or duplicates the actual send result.
     */
    public function sendToToken(
        string $token,
        string $title,
        string $body,
        array $data = [],
        ?string $type = null,
        bool $bypassPreferences = false,
    ): bool {
        $this->lastSkipReason = null;

        // Platform master switch (notifications.push_enabled):
        // gates every send, including preference-bypassing tests.
        if (! \App\Features\admin\Support\PlatformSettings::pushEnabled()) {
            $this->lastSkipReason = 'platform_disabled';
            Log::info('PushNotificationService::sendToToken skipped - push disabled platform-wide');

            return false;
        }

        $device = PushNotificationDevice::where('token_hash', hash('sha256', $token))
            ->first();

        if (! $bypassPreferences && $device) {
            $skipReason = $this->preferenceSkipReason($device->user_id, $type ?? $this->inferType($data));
            if ($skipReason !== null) {
                $this->lastSkipReason = $skipReason;
                Log::info('PushNotificationService::sendToToken skipped by preferences', [
                    'user_id' => $device->user_id,
                    'reason' => $skipReason,
                ]);

                return false;
            }
        }

        if (! $this->isConfigured()) {
            Log::warning('PushNotificationService::sendToToken skipped - Firebase not configured.');
            return false;
        }

        try {
            $message = CloudMessage::withTarget('token', $token)
                ->withNotification(FirebaseNotification::create($title, $body))
                ->withData($this->normalizeDataForFirebase($data));

            $this->messaging->send($message);
        } catch (\Throwable $e) {
            Log::error('PushNotificationService::sendToToken failed: ' . $e->getMessage());

            if ($device) {
                $this->guarded(fn () => $device->recordError($e->getMessage()), 'record device error');
            }

            $this->recordHistory($device, $title, $body, $data, 'failed', $e->getMessage());

            return false;
        }

        if ($device) {
            $this->guarded(fn () => $device->update(['last_used_at' => now()]), 'mark device used');
        }

        $this->recordHistory($device, $title, $body, $data, 'sent');

        return true;
    }

    /**
     * Send a push to all of a user's active devices.
     *
     * Preferences policy:
     * - No DeliveryPreferences record => send is allowed. Records are
     *   only created lazily when the user opens the preferences
     *   endpoint (nothing creates one at registration), and a fresh
     *   record defaults to all-off; default-denying record-less users
     *   would silently stop pushes for every existing user who never
     *   opened that screen.
     * - Record exists => master switch, per-type toggle (for known
     *   types), quiet hours and the daily cap are enforced.
     * - $bypassPreferences skips all of the above. Reserved for
     *   explicit test sends (user testing their own device, admin
     *   send-test), never for regular notifications.
     *
     * @return array{sent: int, failed: int, skipped: int, skip_reason: ?string, total_devices: int}
     */
    public function sendToUser(
        string $userId,
        string $title,
        string $body,
        array $data = [],
        ?string $type = null,
        bool $bypassPreferences = false,
    ): array {
        // Fan-out bound (#61): most-recently-used devices only, even
        // for legacy accounts already over the registration cap.
        $devices = PushNotificationDevice::where('user_id', $userId)
            ->whereNull('deleted_at')
            ->orderByDesc('last_used_at')->orderByDesc('created_at')
            ->limit(self::MAX_DEVICES_PER_USER)
            ->get();

        $result = [
            'sent' => 0,
            'failed' => 0,
            'skipped' => 0,
            'skip_reason' => null,
            'total_devices' => $devices->count(),
        ];

        if (! \App\Features\admin\Support\PlatformSettings::pushEnabled()) {
            $result['skipped'] = $devices->count();
            $result['skip_reason'] = 'platform_disabled';

            return $result;
        }

        $remainingAllowance = null;
        if (! $bypassPreferences) {
            $preferences = DeliveryPreferences::where('user_id', $userId)->first();
            if ($preferences) {
                $skipReason = $preferences->pushSkipReason($type ?? $this->inferType($data));
                if ($skipReason !== null) {
                    $result['skipped'] = $devices->count();
                    $result['skip_reason'] = $skipReason;
                    Log::info('PushNotificationService::sendToUser skipped by preferences', [
                        'user_id' => $userId,
                        'reason' => $skipReason,
                        'devices' => $devices->count(),
                    ]);

                    return $result;
                }
                $remainingAllowance = $preferences->remainingDailyAllowance();
            }
        }

        foreach ($devices as $device) {
            if ($remainingAllowance !== null && $remainingAllowance <= 0) {
                $result['skipped']++;
                $result['skip_reason'] = 'daily_cap';
                continue;
            }

            try {
                $token = $device->getDecryptedToken();
            } catch (\Throwable $e) {
                Log::error('PushNotificationService: could not decrypt device token', [
                    'device_id' => $device->id,
                    'error' => $e->getMessage(),
                ]);
                $result['failed']++;
                continue;
            }

            // Preferences were already gated above for the whole user;
            // bypass per-token so the daily cap is counted once here.
            if ($this->sendToToken($token, $title, $body, $data, $type, bypassPreferences: true)) {
                $result['sent']++;
                if ($remainingAllowance !== null) {
                    $remainingAllowance--;
                }
            } else {
                $result['failed']++;
            }
        }

        return $result;
    }

    /**
     * Register (or re-register) a device token.
     *
     * Restore-and-reassign policy: if a row with this token exists —
     * including soft-deleted — it is restored and reassigned to
     * $userId instead of inserting a duplicate. This keeps token
     * rotation (previous token soft-deleted, new token registered,
     * or the same token coming back) from colliding with the unique
     * token_hash index. A LIVE row owned by another user always
     * conflicts; $transfer is accepted for client compatibility
     * and deliberately ignored (audit 2026-12-30 #14).
     */
    public function registerDevice(string $userId, string $token, string $provider, string $deviceType, ?string $previousToken = null, bool $transfer = false): PushNotificationDevice
    {
        if ($previousToken && $previousToken !== $token) {
            // Only the owner's own previous token may be retired,
            // and only then are its offline operations purged
            // (audit 2026-12-30 #13).
            $deleted = PushNotificationDevice::where('token_hash', hash('sha256', $previousToken))
                ->where('user_id', $userId)
                ->delete();
            if ($deleted > 0) {
                (new OfflineSyncEngine())->purgeDeviceOperations([strtolower($previousToken)]);
            }
        }

        $tokenHash = hash('sha256', $token);

        $existing = PushNotificationDevice::withTrashed()
            ->where('token_hash', $tokenHash)
            ->first();

        if ($existing) {
            // A LIVE device belonging to someone else is never
            // reassigned on a self-asserted transfer flag (audit
            // 2026-12-30 #14): token knowledge is not ownership.
            // The owner must unregister first; soft-deleted rows
            // (unregistered / logged out) may then be restored by
            // a new owner, with secret/offline state cleared.
            if (!$existing->trashed() && (string) $existing->user_id !== $userId) {
                throw new \App\Features\PushNotifications\Exceptions\DeviceTokenConflictException(
                    'Device token is already registered to another user.'
                );
            }

            return $this->enforceDeviceCap($this->restoreAndReassign($existing, $userId, $provider, $deviceType, $token));
        }

        try {
            return $this->enforceDeviceCap(PushNotificationDevice::create([
                'user_id' => $userId,
                'provider' => $provider,
                'device_type' => $deviceType,
                'token' => $token,
                'last_used_at' => now(),
            ]));
        } catch (UniqueConstraintViolationException|ValidationException $e) {
            // Lost a race with a concurrent registration of the same
            // token (DB unique index, or the model validator seeing
            // the winner's live row). Reuse that row instead of 500ing.
            $device = PushNotificationDevice::withTrashed()
                ->where('token_hash', $tokenHash)
                ->first();

            if (! $device) {
                throw $e;
            }

            if (!$device->trashed() && (string) $device->user_id !== $userId) {
                throw new \App\Features\PushNotifications\Exceptions\DeviceTokenConflictException(
                    'Device token is already registered to another user.'
                );
            }

            return $this->enforceDeviceCap($this->restoreAndReassign($device, $userId, $provider, $deviceType, $token));
        }
    }

    /** Evict least-recently-used live devices beyond the cap (#61). */
    private function enforceDeviceCap(PushNotificationDevice $keep): PushNotificationDevice
    {
        $excess = PushNotificationDevice::where('user_id', $keep->user_id)
            ->whereNull('deleted_at')
            ->orderByDesc('last_used_at')->orderByDesc('created_at')
            ->pluck('id')
            ->slice(self::MAX_DEVICES_PER_USER);
        // The just-registered device is most-recent, so it is never
        // in $excess; guard anyway against clock ties.
        $excess = $excess->reject(fn ($id) => (string) $id === (string) $keep->id);
        if ($excess->isNotEmpty()) {
            PushNotificationDevice::whereIn('id', $excess)->delete();
        }

        return $keep;
    }

    public function unregisterDevice(string $token, ?string $userId = null): void
    {
        $deleted = PushNotificationDevice::where('token_hash', hash('sha256', $token))
            ->when($userId !== null, fn ($q) => $q->where('user_id', $userId))
            ->delete();
        // Purge only if a row was actually removed: with a user
        // scope, naming another user's token deletes nothing and
        // must purge nothing (audit 2026-12-30 #13). Unscoped
        // calls are internal/operator paths.
        if ($deleted > 0) {
            (new OfflineSyncEngine())->purgeDeviceOperations([strtolower($token)]);
        }
    }

    private function restoreAndReassign(
        PushNotificationDevice $device,
        string $userId,
        string $provider,
        string $deviceType,
        string $token,
    ): PushNotificationDevice {
        if ($device->trashed()) {
            $device->restore();
        }

        $ownerChanged = (string) $device->user_id !== $userId;

        $device->forceFill([
            'user_id' => $userId,
            // A new owner must not inherit the previous owner's offline
            // secret/enablement.
            'device_secret' => $ownerChanged ? null : $device->device_secret,
            'offline_enabled' => $ownerChanged ? false : $device->offline_enabled,
            'last_sync_at' => $ownerChanged ? null : $device->last_sync_at,
            'provider' => $provider,
            'device_type' => $deviceType,
            // Refresh the encrypted copy in case it was missing/stale;
            // the mutator also recomputes token_hash (same value).
            'token' => $token,
            'last_error' => null,
            'error_count' => 0,
            'last_used_at' => now(),
        ])->save();

        return $device;
    }

    private function preferenceSkipReason(string $userId, ?string $type): ?string
    {
        $preferences = DeliveryPreferences::where('user_id', $userId)->first();

        // No record = never opted in/out via the preferences screen;
        // allow (see sendToUser docblock for the reasoning).
        return $preferences?->pushSkipReason($type);
    }

    private function inferType(array $data): ?string
    {
        foreach (['notification_type', 'type'] as $key) {
            if (isset($data[$key]) && is_string($data[$key])) {
                return $data[$key];
            }
        }

        return null;
    }

    /**
     * Record a history row without ever letting its failure affect
     * the send result. Unknown tokens record a null user_id/device_id
     * (both columns are nullable).
     */
    private function recordHistory(
        ?PushNotificationDevice $device,
        string $title,
        string $body,
        array $data,
        string $status,
        ?string $errorMessage = null,
    ): void {
        try {
            // Savepoint (nested transaction): on Postgres a failed
            // history write would otherwise abort the caller's whole
            // transaction (25P02 on every later statement), masking
            // the send result this method exists to protect.
            DB::transaction(fn () => PushNotificationHistory::create([
                'user_id' => $device?->user_id,
                'device_id' => $device?->id,
                'title' => $title,
                'body' => $body,
                'data' => $data,
                'status' => $status,
                'sent_at' => now(),
                'error_message' => $errorMessage,
                'gateway_response' => $errorMessage === null
                    ? ['provider' => 'firebase']
                    : ['provider' => 'firebase', 'error' => $errorMessage],
            ]));
        } catch (\Throwable $e) {
            Log::error('PushNotificationService: failed to record push history', [
                'status' => $status,
                'device_id' => $device?->id,
                'error' => $e->getMessage(),
            ]);
        }
    }

    private function guarded(callable $callback, string $what): void
    {
        try {
            $callback();
        } catch (\Throwable $e) {
            Log::error("PushNotificationService: failed to {$what}", ['error' => $e->getMessage()]);
        }
    }

    /**
     * Firebase data payloads must be string=>string. Normalize scalars
     * and JSON-encode anything nested instead of letting the SDK throw.
     *
     * @return array<string, string>
     */
    private function normalizeDataForFirebase(array $data): array
    {
        $normalized = [];
        foreach ($data as $key => $value) {
            if ($value === null) {
                continue;
            }
            $normalized[(string) $key] = match (true) {
                is_bool($value) => $value ? 'true' : 'false',
                is_scalar($value) => (string) $value,
                default => json_encode($value) ?: '',
            };
        }

        return $normalized;
    }
}
