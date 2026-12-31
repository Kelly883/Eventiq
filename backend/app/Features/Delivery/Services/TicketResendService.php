<?php

namespace App\Features\Delivery\Services;

use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Jobs\SendTicketDeliveryJob;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Notifications\Services\InboxNotificationService;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * The one canonical ticket (re)delivery path. Every resend surface —
 * POST /tickets/{id}/resend-delivery, resend-email|sms|dashboard and
 * the admin delivery endpoints — funnels through here so the gates
 * cannot diverge:
 *
 *  - void / purged / checked-in tickets refused
 *  - fraud hold (blocking event on ticket OR order) refused
 *  - refunded / chargeback orders and refunded tickets refused
 *  - email preference (email_ticket_updates=false) refused for email
 *  - recipient must be the ticket owner's (email) when supplied
 *  - max attempts enforced; a DeliveryEvent row is written/updated
 *    as 'pending' and SendTicketDeliveryJob is actually dispatched
 *    (after commit). The job marks the row sent/failed truthfully —
 *    'pending' in the response means queued, never fake success.
 */
class TicketResendService
{
    public const CHANNELS = ['email', 'sms', 'dashboard'];

    /**
     * Rolling resend budget per ticket+channel (attempts in the
     * last 24h, purchase delivery included). A successful delivery
     * previously reset the cap: each resend created a fresh
     * attempt_count=1 row, so email/SMS could be re-sent without
     * bound beyond the route throttle.
     */
    public const RESEND_ATTEMPTS_PER_DAY = 5;

    /**
     * @return array{ok: bool, http: int, reason: ?string, message: string, event: ?DeliveryEvent}
     */
    public function resend(Ticket $ticket, string $channel, ?string $recipient = null, ?User $actor = null): array
    {
        if (! in_array($channel, self::CHANNELS, true)) {
            return $this->fail(422, 'invalid_channel', "Unsupported delivery channel: {$channel}");
        }

        $ticket->loadMissing(['order', 'user', 'event', 'ticketTier']);

        if (in_array($ticket->status, ['void', 'purged', 'checked_in'], true)) {
            return $this->fail(403, 'ticket_blocked', 'Cannot resend delivery for a blocked ticket. Contact support.');
        }

        if ($ticket->fraudHeld()) {
            return $this->fail(403, 'fraud_held', 'Cannot resend delivery for a ticket under fraud investigation. Contact support.');
        }

        $order = $ticket->order;
        if (($order && in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true))
            || in_array($ticket->refund_status, ['refunded', 'fully_refunded', 'charged_back', 'voided'], true)) {
            return $this->fail(403, 'order_refunded', 'Cannot resend delivery for a refunded order. Contact support.');
        }

        $recipient = $recipient !== null && $recipient !== '' ? $recipient : $this->defaultRecipient($ticket, $channel);

        if ($channel === 'email') {
            if (! $recipient) {
                return $this->fail(422, 'no_email_address', 'No email address on file for email delivery.');
            }
            if (! filter_var($recipient, FILTER_VALIDATE_EMAIL)) {
                return $this->fail(400, 'invalid_email', 'Invalid email format.');
            }
            $ownerEmail = $ticket->user?->email;
            // Guest tickets (no user row) still have an attendee
            // email on file: an arbitrary recipient must not pass
            // merely because ownerEmail is empty.
            if (($ownerEmail || $ticket->attendee_email)
                && strcasecmp($recipient, (string) $ownerEmail) !== 0
                && strcasecmp($recipient, (string) $ticket->attendee_email) !== 0) {
                return $this->fail(400, 'recipient_mismatch', 'Recipient email must match the ticket owner email. Contact support for assistance.');
            }
            if ($ticket->user_id
                && ! app(InboxNotificationService::class)->emailAllowed((string) $ticket->user_id, 'ticket_updates')) {
                return $this->fail(403, 'email_preference_off', 'Ticket emails are turned off in notification preferences.');
            }
        }

        if ($channel === 'sms' && ! $recipient) {
            return $this->fail(422, 'no_phone_number', 'No phone number on file for SMS delivery.');
        }
        if ($channel === 'sms' && ! preg_match('/^\+[1-9]\d{7,14}$/', (string) $recipient)) {
            return $this->fail(400, 'invalid_phone', 'Phone number must be in E.164 format (e.g. +2348012345678).');
        }
        if ($channel === 'sms' && ! $this->smsRecipientAllowed($ticket, (string) $recipient)) {
            // Same rule as email: the ticket reference must not be
            // SMS-able to an arbitrary number (unaudited transfer +
            // platform-cost spam). Owner phone on file or a verified
            // delivery-settings phone only.
            return $this->fail(400, 'recipient_mismatch', 'Recipient phone must match the phone number on file. Contact support for assistance.');
        }

        // Rolling budget regardless of latest status: sum attempts
        // whose last attempt was within 24h (a sent latest row no
        // longer resets the cap by spawning a fresh row).
        $attemptsLastDay = (int) DeliveryEvent::where('ticket_id', $ticket->id)
            ->where('channel', $channel)
            ->where('last_attempt_at', '>=', now()->subDay())
            ->sum('attempt_count');
        if ($attemptsLastDay >= self::RESEND_ATTEMPTS_PER_DAY) {
            return $this->fail(429, 'resend_budget_exceeded',
                'Delivery resend limit reached for this ticket. Please try again later.');
        }

        // Autocommit conditional claim, no DB::transaction +
        // lockForUpdate (aborts SQLSTATE 25P02 on the Neon pooler).
        // The claim UPDATE only lands while the latest row still
        // holds the observed attempt_count/status, so concurrent
        // resends cannot both increment past max_attempts or both
        // dispatch; the loser re-reads and re-evaluates (in-progress
        // / max-attempts) instead of double-sending.
        \App\Support\AbortedConnectionGuard::clear('ticket_delivery.resend', $actor?->id !== null ? (string) $actor->id : null);
        $event = null;
        for ($try = 0; $try < 3; $try++) {
            $latest = DeliveryEvent::where('ticket_id', $ticket->id)
                ->where('channel', $channel)
                ->orderByDesc('created_at')->orderByDesc('id')
                ->first();

            if ($latest && $latest->attempt_count >= $latest->max_attempts
                && in_array($latest->status, ['failed', 'pending'], true)) {
                $event = null;
                break;
            }
            // PRD step 149: 409 while a delivery attempt is in flight
            // (admins may deliberately override via the admin surface).
            if ($latest && $latest->status === 'pending'
                && ! ($actor && method_exists($actor, 'hasRole') && $actor->hasRole('admin'))
                && $latest->last_attempt_at
                && $latest->last_attempt_at->greaterThan(now()->subMinutes(2))) {
                $event = 'in_progress';
                break;
            }

            // Exponential backoff: 5, 10, 20... capped at 60 minutes.
            $attempt = $latest ? $latest->attempt_count + 1 : 1;
            $nextRetryAt = now()->addMinutes(min(60, 5 * (2 ** max(0, $attempt - 1))));
            if ($latest && in_array($latest->status, ['failed', 'pending'], true)) {
                // recipient is an encrypted cast: a query-builder
                // update bypasses casts, so encrypt explicitly or
                // the row becomes unreadable (DecryptException).
                $claimed = DeliveryEvent::whereKey($latest->id)
                    ->where('attempt_count', $latest->attempt_count)
                    ->where('status', $latest->status)
                    ->update([
                        'status' => 'pending',
                        'recipient' => $recipient !== null
                            ? \Illuminate\Support\Facades\Crypt::encryptString($recipient)
                            : null,
                        'subject' => $this->subject($ticket),
                        'body' => $this->body($ticket),
                        'next_retry_at' => $nextRetryAt,
                        'last_attempt_at' => now(),
                        'attempt_count' => $latest->attempt_count + 1,
                        'error_message' => null,
                        'updated_at' => now(),
                    ]);
                if ($claimed === 1) {
                    $event = $latest->fresh();
                    break;
                }
                continue; // lost the claim race: re-read + re-evaluate
            }

            $event = DeliveryEvent::create([
                'ticket_id' => $ticket->id,
                'user_id' => $ticket->user_id,
                'event_id' => $ticket->event_id,
                'order_id' => $ticket->order_id,
                'channel' => $channel,
                'status' => 'pending',
                'ticket_reference' => $ticket->ticket_id ?? $ticket->id,
                'recipient' => $recipient,
                'subject' => $this->subject($ticket),
                'body' => $this->body($ticket),
                'attempt_count' => 1,
                'max_attempts' => 3,
                'last_attempt_at' => now(),
                'next_retry_at' => $nextRetryAt,
            ]);
            break;
        }
        if ($event === null && $try >= 3) {
            // Claim kept losing to concurrent resends: an attempt
            // is in flight by construction.
            $event = 'in_progress';
        }

        if ($event === null) {
            return $this->fail(400, 'max_attempts_exceeded', 'Maximum delivery attempts exceeded. Contact support.');
        }
        if ($event === 'in_progress') {
            return $this->fail(409, 'delivery_in_progress', 'A delivery attempt is already in progress for this ticket.');
        }

        SendTicketDeliveryJob::dispatch($channel, $this->jobPayload($ticket, $channel, $recipient, $event));

        // PRD step 149: audit every resend with actor + timestamp.
        // Best-effort: the job is already dispatched, so an audit
        // failure must not 500 the resend (a retry would then hit
        // in-progress/max-attempts for a send that did happen).
        if ($actor) {
            try {
                \App\Models\AuditLog::create([
                    'user_id' => $actor->id,
                    'action' => 'ticket_delivery_resend',
                    'target_type' => 'ticket',
                    'target_id' => (string) $ticket->id,
                    'status' => 'success',
                    'description' => "Ticket delivery resend via {$channel}",
                    'metadata' => [
                        'delivery_event_id' => $event->id,
                        'channel' => $channel,
                        'attempt_count' => $event->attempt_count,
                    ],
                ]);
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('ticket_delivery_resend audit failed', [
                    'ticket_id' => (string) $ticket->id, 'error' => $e->getMessage(),
                ]);
            }
        }

        // Truthful status: 'pending' when queued async, the actual
        // outcome when the queue ran inline (sync).
        $event->refresh();

        return [
            'ok' => true,
            'http' => 200,
            'reason' => null,
            'message' => 'Delivery resend initiated.',
            'event' => $event,
        ];
    }

    /**
     * Record purchase-time delivery for a freshly issued ticket:
     * dashboard delivery is immediate (ticket is in the account),
     * email is pending until the order email job marks it, or
     * blocked when email_ticket_updates is off. Idempotent per
     * ticket+channel so fulfilment healing never duplicates rows.
     */
    public function recordPurchaseDelivery(Ticket $ticket): void
    {
        if (! Schema::hasTable('delivery_events')) {
            return;
        }

        $ticket->loadMissing(['user', 'event']);
        $recipient = $ticket->attendee_email ?? $ticket->user?->email;
        $emailAllowed = ! $ticket->user_id
            || app(InboxNotificationService::class)->emailAllowed((string) $ticket->user_id, 'ticket_updates');

        DeliveryEvent::firstOrCreate(
            ['ticket_id' => $ticket->id, 'channel' => 'dashboard'],
            [
                'user_id' => $ticket->user_id,
                'event_id' => $ticket->event_id,
                'order_id' => $ticket->order_id,
                'status' => 'sent',
                'ticket_reference' => $ticket->ticket_id ?? $ticket->id,
                'recipient' => $recipient,
                'subject' => $this->subject($ticket),
                'body' => $this->body($ticket),
                'attempt_count' => 1,
                'max_attempts' => 3,
                'last_attempt_at' => now(),
                'delivered_at' => now(),
            ]
        );

        DeliveryEvent::firstOrCreate(
            ['ticket_id' => $ticket->id, 'channel' => 'email'],
            [
                'user_id' => $ticket->user_id,
                'event_id' => $ticket->event_id,
                'order_id' => $ticket->order_id,
                'status' => $emailAllowed ? 'pending' : 'blocked',
                'ticket_reference' => $ticket->ticket_id ?? $ticket->id,
                'recipient' => $recipient,
                'subject' => $this->subject($ticket),
                'body' => $this->body($ticket),
                'attempt_count' => $emailAllowed ? 1 : 0,
                'max_attempts' => 3,
                'last_attempt_at' => $emailAllowed ? now() : null,
                'next_retry_at' => $emailAllowed ? now()->addMinutes(10) : null,
                'error_message' => $emailAllowed ? null : 'email_preference_off',
            ]
        );
    }

    /**
     * Dispatch the single order ticket-email job after purchase,
     * gated by email_ticket_updates. The job marks every pending
     * per-ticket email DeliveryEvent for the order sent/failed.
     * Returns false when preference-gated (events already recorded
     * as blocked at fulfilment).
     */
    public function dispatchPurchaseEmail(\App\Features\Checkout\Models\Order $order): bool
    {
        $order->loadMissing(['user', 'event']);
        if (! $order->user?->email) {
            return false;
        }
        if (! app(InboxNotificationService::class)->emailAllowed((string) $order->user_id, 'ticket_updates')) {
            // PRD 203 backup method: email is off, so fall back to the
            // configured backup channel instead of dropping delivery.
            return $this->dispatchBackupDelivery($order);
        }

        $eventIds = Schema::hasTable('delivery_events')
            ? DeliveryEvent::where('order_id', $order->id)
                ->where('channel', 'email')
                ->where('status', 'pending')
                ->pluck('id')
                ->all()
            : [];

        $job = SendTicketDeliveryJob::dispatch('email', [
            'to' => $this->deliveryEmailAddress($order) ?? $order->user->email,
            'subject' => 'Your tickets for ' . ($order->event->title ?? 'your event'),
            'body' => 'Thanks for your purchase! Your tickets are ready - view them in your dashboard.',
            'delivery_event_ids' => $eventIds,
        ]);

        // PRD 203 delivery timing: scheduled delivery delays the job
        // until 1h/24h before the event starts (immediate when that
        // moment has already passed).
        $delayUntil = $this->scheduledDeliveryAt($order);
        if ($delayUntil !== null) {
            $job->delay($delayUntil);
        }

        // SMS as an additional enabled method sends alongside email.
        $this->dispatchSmsIfEnabled($order);

        return true;
    }

    /** Delivery-settings row for the order's user, or null. */
    private function deliverySettings(\App\Features\Checkout\Models\Order $order): ?object
    {
        if (! $order->user_id || ! Schema::hasTable('delivery_preferences')) {
            return null;
        }

        return DB::table('delivery_preferences')->where('user_id', $order->user_id)->first();
    }

    private function deliveryEmailAddress(\App\Features\Checkout\Models\Order $order): ?string
    {
        $settings = $this->deliverySettings($order);
        $stored = $settings->email_address ?? null;
        if (! $stored) {
            return null;
        }
        try {
            $email = \Illuminate\Support\Facades\Crypt::decryptString($stored);
        } catch (\Throwable) {
            $email = $stored; // legacy plaintext row
        }
        // Verified-contact gate (same rule the resend SMS path
        // already applied): an unverified delivery-settings email
        // must not receive purchase mail — that let a buyer point
        // platform email at an arbitrary victim. Returning null
        // makes the caller fall back to the account email. The
        // account email itself counts as verified when the account
        // email is verified (mirrors DeliverySettingsController).
        $verified = ! empty($settings->email_verified)
            || (strcasecmp($email, (string) $order->user?->email) === 0
                && $order->user?->email_verified_at !== null);

        return $verified ? $email : null;
    }

    private function deliveryPhone(\App\Features\Checkout\Models\Order $order): ?string
    {
        $settings = $this->deliverySettings($order);
        $stored = $settings->phone_number ?? null;
        // Only a verified delivery-settings phone may receive
        // purchase SMS/backup messages; an unverified stored number
        // falls back to the account phone on file (the resend path
        // already required phone_verified for the stored number).
        if ($stored && ! empty($settings->phone_verified)) {
            try {
                return \Illuminate\Support\Facades\Crypt::decryptString($stored);
            } catch (\Throwable) {
                return $stored;
            }
        }

        return $order->user?->phone ?? null;
    }

    private function scheduledDeliveryAt(\App\Features\Checkout\Models\Order $order): ?\Illuminate\Support\Carbon
    {
        $settings = $this->deliverySettings($order);
        $timing = $settings->delivery_timing ?? 'immediate';
        $hours = match ($timing) {
            'scheduled_1h_before' => 1,
            'scheduled_24h_before' => 24,
            default => null,
        };
        $start = $order->event?->start_datetime ?? null;
        if ($hours === null || ! $start) {
            return null;
        }
        $at = \Illuminate\Support\Carbon::parse($start)->subHours($hours);

        return $at->isFuture() ? $at : null;
    }

    private function dispatchSmsIfEnabled(\App\Features\Checkout\Models\Order $order): bool
    {
        $settings = $this->deliverySettings($order);
        if (! $settings || empty($settings->sms_enabled)) {
            return false;
        }
        $phone = $this->deliveryPhone($order);
        if (! $phone || ! preg_match('/^\+[1-9]\d{7,14}$/', $phone)) {
            return false;
        }
        SendTicketDeliveryJob::dispatch('sms', [
            'to' => $phone,
            'message' => 'Your tickets for ' . ($order->event->title ?? 'your event') . ' are ready - view them in your dashboard.',
        ]);

        return true;
    }

    private function dispatchBackupDelivery(\App\Features\Checkout\Models\Order $order): bool
    {
        $settings = $this->deliverySettings($order);
        $backup = $settings->backup_method ?? null;
        if ($backup === 'sms') {
            $phone = $this->deliveryPhone($order);
            if ($phone && preg_match('/^\+[1-9]\d{7,14}$/', $phone)) {
                SendTicketDeliveryJob::dispatch('sms', [
                    'to' => $phone,
                    'message' => 'Your tickets for ' . ($order->event->title ?? 'your event') . ' are ready - view them in your dashboard.',
                ]);

                return true;
            }
        }
        // Dashboard backup needs no dispatch: tickets are already in
        // the account and the dashboard DeliveryEvent records that.
        return $backup === 'dashboard';
    }

    public function jobPayload(Ticket $ticket, string $channel, ?string $recipient, ?DeliveryEvent $event = null): array
    {
        $payload = [
            'ticket_reference' => $ticket->ticket_id ?? $ticket->id,
            'user_id' => $ticket->user_id,
            'delivery_event_id' => $event?->id,
            'payload' => ['event' => $ticket->event?->title],
        ];

        if ($channel === 'email') {
            $payload['to'] = $recipient;
            $payload['subject'] = $this->subject($ticket);
            $payload['body'] = $this->body($ticket);
        } elseif ($channel === 'sms') {
            $payload['to'] = $recipient;
            $payload['message'] = 'Your ticket: ' . ($ticket->ticket_id ?? $ticket->id);
        }

        return $payload;
    }

    private function smsRecipientAllowed(Ticket $ticket, string $recipient): bool
    {
        $normalize = fn (?string $v) => preg_replace('/\D+/', '', (string) $v);
        $target = $normalize($recipient);
        $allowed = array_filter([$normalize($ticket->user?->phone ?? null)]);
        if ($ticket->user_id && Schema::hasTable('delivery_preferences')) {
            $row = DB::table('delivery_preferences')->where('user_id', $ticket->user_id)->first();
            if ($row && ! empty($row->phone_verified) && ! empty($row->phone_number)) {
                try {
                    $allowed[] = $normalize(\Illuminate\Support\Facades\Crypt::decryptString($row->phone_number));
                } catch (\Throwable) {
                    $allowed[] = $normalize($row->phone_number);
                }
            }
        }

        return $target !== '' && in_array($target, $allowed, true);
    }

    private function defaultRecipient(Ticket $ticket, string $channel): ?string
    {
        return match ($channel) {
            'email', 'dashboard' => $ticket->attendee_email ?? $ticket->user?->email,
            'sms' => $ticket->user?->phone ?? null,
            default => null,
        };
    }

    private function subject(Ticket $ticket): string
    {
        $tierName = $ticket->ticketTier?->name ?? $ticket->tier ?? null;

        return $tierName ? "Your ticket - {$tierName}" : 'Your ticket';
    }

    private function body(Ticket $ticket): string
    {
        $eventTitle = $ticket->event?->title;

        return 'Ticket reference: ' . ($ticket->ticket_id ?? $ticket->id)
            . ($eventTitle ? " for {$eventTitle}" : '')
            . '. View it in your dashboard.';
    }

    private function fail(int $http, string $reason, string $message): array
    {
        return ['ok' => false, 'http' => $http, 'reason' => $reason, 'message' => $message, 'event' => null];
    }
}
