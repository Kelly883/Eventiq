<?php

namespace App\Features\CheckIn\Services;

use App\Features\CheckIn\Models\CheckIn;
use App\Features\CheckIn\Policies\CheckInPolicy;
use App\Features\Checkout\Models\Ticket;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * The one check-in path. Every door surface — venue store, manual
 * TCK- entry, QR check-in, bulk, QR offline-sync and the offline
 * inbox engine — funnels through here so the gates cannot diverge:
 *
 *  - fraud hold (blocking fraud event on ticket OR order)
 *  - QR revocation and QR expiry (qr_code_expires_at) at scan time
 *  - selected-event match when the caller supplies an event
 *  - event-ended (by end_datetime) judged at scan time, so an
 *    offline scan made during the event still applies when synced
 *    after it ends
 *  - duplicate safety via row lock + conditional update
 *    (status='valid' AND not checked in), never read-then-write
 *  - a check_ins row (when the table exists) and an audit log row
 *    on every successful check-in, whatever the surface
 *
 * Outcomes: checked_in | duplicate | fraud_held | event_mismatch |
 * event_ended | invalid_status | not_found | forbidden.
 * Callers map outcomes to their own response shapes.
 */
class CheckInService
{
    public function __construct(private readonly CheckInPolicy $policy = new CheckInPolicy())
    {
    }

    /** Case-insensitive TCK-/TKT- or UUID resolution, PG-safe. */
    public function resolveTicket(string $code): ?Ticket
    {
        $code = trim($code);
        if ($code === '') {
            return null;
        }

        $ticket = Ticket::resolveByCode($code);
        if ($ticket) {
            return $ticket;
        }

        // Signed QR payloads (current v2: format and legacy CBC):
        // verify cryptographically instead of relying on the stored
        // payload string still matching byte-for-byte.
        $signed = $this->resolveSignedQrPayload($code);
        if ($signed) {
            return $signed;
        }

        // Stored QR payloads are exact-match only.
        return Ticket::where('qr_code_data', $code)->first();
    }

    /**
     * Resolve a signed QR payload (v2: AES-GCM, or legacy CBC) to
     * its ticket. Signature, ticket/event binding and nonce
     * currency are all verified; anything else returns null.
     * Venue check-in previously only understood the old Laravel
     * Crypt payload, so every current v2 QR scan was rejected.
     */
    public function resolveSignedQrPayload(string $code): ?Ticket
    {
        $code = trim($code);
        if (! str_starts_with($code, 'v2:') && strlen($code) <= 60) {
            return null;
        }
        try {
            $payload = \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::decrypt($code);
        } catch (\Throwable) {
            return null;
        }
        if (! $payload || ! isset($payload['ticket_id'], $payload['signature'])) {
            return null;
        }
        $signature = (string) $payload['signature'];
        unset($payload['signature']);
        try {
            if (! \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::verifySignature($payload, $signature)) {
                return null;
            }
        } catch (\Throwable) {
            return null;
        }
        if (! Str::isUuid((string) $payload['ticket_id'])) {
            return null;
        }
        $ticket = Ticket::find($payload['ticket_id']);
        if (! $ticket) {
            return null;
        }
        if (isset($payload['event_id']) && (string) $payload['event_id'] !== (string) $ticket->event_id) {
            return null;
        }
        if ($ticket->qr_nonce && isset($payload['nonce'])
            && ! hash_equals((string) $ticket->qr_nonce, (string) $payload['nonce'])) {
            return null; // superseded QR
        }

        return $ticket;
    }

    public function fraudHeld(Ticket $ticket): bool
    {
        return $ticket->fraudHeld();
    }

    public function eventEnded(Event $event, ?Carbon $at = null): bool
    {
        $end = $event->end_datetime ?? $event->start_datetime;

        return $end !== null && ($at ?? now())->greaterThan($end);
    }

    /**
     * @param  array{
     *     selected_event_id?: string|int|null,
     *     scanned_at?: Carbon|string|null,
     *     checked_in_at?: Carbon|string|null,
     *     device_checked_in_at?: Carbon|string|null,
     *     device_scan_id?: ?string,
     *     client_mutation_id?: ?string,
     *     method?: string,
     *     enforce_access?: bool,
     *     audit_action?: string,
     * }  $options
     * @return array{outcome: string, ticket: ?Ticket, check_in: ?CheckIn, reason: ?string}
     */
    public function checkIn(Ticket|string $ticket, User $actor, array $options = []): array
    {
        $ticketId = $ticket instanceof Ticket ? $ticket->id : $ticket;
        if (! Str::isUuid((string) $ticketId)) {
            $resolved = $this->resolveTicket((string) $ticketId);
            if (! $resolved) {
                return $this->result('not_found');
            }
            $ticketId = $resolved->id;
        }

        $method = $options['method'] ?? 'api';
        $scannedAt = isset($options['scanned_at']) ? Carbon::parse($options['scanned_at']) : now();
        // Server receipt time is the stored checked_in_at unless a
        // caller explicitly supplies one; the device claim lives in
        // device_checked_in_at / audit metadata. Storing the claimed
        // scanned_at falsified attendance for backdated scans.
        $checkedInAt = isset($options['checked_in_at']) ? Carbon::parse($options['checked_in_at']) : now();

        // Autocommit (Neon pooler 25P02 shape): the conditional
        // UPDATE below is the duplicate race guard; an explicit
        // transaction + row lock around ~10 statements (policy
        // Schema probes, audit, inbox notification) is what
        // poisons on the pooler.
        \App\Support\AbortedConnectionGuard::clear('check_in', (string) $actor->id);
        return (function () use ($ticketId, $actor, $options, $method, $scannedAt, $checkedInAt) {
            $locked = Ticket::whereKey($ticketId)->first();
            if (! $locked) {
                return $this->result('not_found');
            }

            // Soft-deleted events are not check-in-able (404 upstream).
            $event = Event::find($locked->event_id);
            if (! $event) {
                return $this->result('not_found', $locked);
            }

            $selectedEventId = $options['selected_event_id'] ?? null;
            if ($selectedEventId !== null && $selectedEventId !== ''
                && (string) $selectedEventId !== (string) $locked->event_id) {
                $this->audit($locked, $actor, 'check_in_rejected', $method, [
                    'reason' => 'event_mismatch',
                    'selected_event_id' => (string) $selectedEventId,
                ]);

                return $this->result('event_mismatch', $locked, 'Ticket does not belong to the selected event.');
            }

            if (($options['enforce_access'] ?? true)
                && (! $this->policy->isVenueStaff($actor) || ! $this->policy->canAccessEvent($actor, $event))) {
                return $this->result('forbidden', $locked, 'You are not authorized to check in tickets for this event.');
            }

            if ($locked->checked_in || $locked->status === 'checked_in' || $locked->checked_in_at !== null) {
                $this->recordDuplicateScan($locked, $actor, $method, $scannedAt);

                return $this->result('duplicate', $locked->fresh(), 'Ticket already checked in.');
            }

            if (in_array($event->status, ['cancelled','flagged','archived'], true)) {
                return $this->result('invalid_status', $locked, 'Event is not open for check-in.');
            }
            if (! empty($locked->qr_revoked_at)) {
                return $this->result('invalid_status', $locked, 'Ticket QR has been revoked.');
            }
            // QR expiry is a credential expiry, judged at scan time
            // (an offline scan made before expiry still applies when
            // synced after it, same as event-ended). Previously
            // check-in ignored qr_code_expires_at entirely, so an
            // expired QR screenshot worked forever.
            if (! empty($locked->qr_code_expires_at)
                && $scannedAt->greaterThan(Carbon::parse($locked->qr_code_expires_at))) {
                $this->audit($locked, $actor, 'check_in_rejected', $method, ['reason' => 'qr_expired']);

                return $this->result('invalid_status', $locked, 'Ticket QR has expired.');
            }
            if ($scannedAt->gt(now()->addMinutes(15))) {
                return $this->result('invalid_status', $locked, 'Scan time is in the future.');
            }
            // Bounded past (audit 2026-12-30 #5/#7): expiry and
            // event-ended are judged at scanned_at so a genuine
            // offline scan applies when synced late — but only
            // within a bounded sync age and the check-in window.
            // Unbounded backdating resurrected expired QRs and
            // ended events indefinitely.
            $maxScanAgeHours = max(1, (int) config('offline_sync.max_scan_age_hours', 24));
            if ($scannedAt->lt(now()->subHours($maxScanAgeHours))) {
                $this->audit($locked, $actor, 'check_in_rejected', $method, [
                    'reason' => 'scan_too_old',
                    'scanned_at' => $scannedAt->toIso8601String(),
                ]);

                return $this->result('invalid_status', $locked, 'Scan time is too old to apply. Please rescan the ticket.');
            }
            $earlyWindowHours = max(0, (int) config('offline_sync.early_window_hours', 24));
            if ($event->start_datetime
                && $scannedAt->lt(Carbon::parse($event->start_datetime)->subHours($earlyWindowHours))
                && $scannedAt->lt(now()->subMinutes(15))) {
                // A claimed past scan from before the check-in
                // window opened. (An online scan stamped ~now for a
                // future event is existing door behaviour, not a
                // backdated claim, and is not rejected here.)
                $this->audit($locked, $actor, 'check_in_rejected', $method, [
                    'reason' => 'scan_before_window',
                    'scanned_at' => $scannedAt->toIso8601String(),
                ]);

                return $this->result('invalid_status', $locked, 'Scan time is before the check-in window for this event.');
            }
            if ($locked->status !== 'valid') {
                return $this->result('invalid_status', $locked, 'Ticket is not valid for check-in.');
            }

            if ($this->fraudHeld($locked)) {
                $this->audit($locked, $actor, 'check_in_rejected', $method, ['reason' => 'fraud_held']);

                return $this->result('fraud_held', $locked, 'Ticket blocked due to fraud investigation.');
            }

            if ($this->eventEnded($event, $scannedAt)) {
                $this->audit($locked, $actor, 'check_in_rejected', $method, ['reason' => 'event_ended']);

                return $this->result('event_ended', $locked, 'This event has ended.');
            }

            // Conditional update is the duplicate race guard: only a
            // still-valid, not-checked-in row transitions. A racing
            // scan that lost the lock sees 0 rows and is a duplicate.
            $updated = Ticket::whereKey($locked->id)
                ->where('status', 'valid')
                ->where(function ($q) {
                    $q->where('checked_in', false)->orWhereNull('checked_in');
                })
                ->whereNull('checked_in_at')
                ->update([
                    'status' => 'checked_in',
                    'checked_in' => true,
                    'checked_in_at' => $checkedInAt,
                    'checked_in_by' => $actor->id,
                    'device_checked_in_at' => isset($options['device_checked_in_at'])
                        ? Carbon::parse($options['device_checked_in_at'])
                        : $locked->device_checked_in_at,
                    'device_scan_id' => $options['device_scan_id'] ?? $locked->device_scan_id,
                    'last_qr_scan_at' => $scannedAt,
                    'qr_nonce' => null,
                    'sync_status' => 'synced',
                    'updated_at' => now(),
                ]);

            if ($updated === 0) {
                return $this->result('duplicate', $locked->fresh(), 'Ticket already checked in.');
            }

            DB::table('tickets')->where('id', $locked->id)->increment('qr_code_scanned_count');

            // Query-builder updates bypass model events; replay the
            // transition so the check-in inbox notification fires on
            // this path exactly as on model-save paths.
            $locked->forceFill([
                'status' => 'checked_in',
                'checked_in' => true,
                'checked_in_at' => $checkedInAt,
                'checked_in_by' => $actor->id,
            ]);
            // Re-save the same values so the model's updated hook
            // (check-in inbox notification) fires with wasChanged.
            $locked->save();
            $locked->refresh();

            $checkIn = null;
            if (true) { // check_ins is migration-guaranteed; no Schema probe in path
                $mutationId = $options['client_mutation_id'] ?? $options['device_scan_id'] ?? null;
                $attrs = [
                    'ticket_id' => $locked->id,
                    'user_id' => $locked->user_id,
                    'event_id' => $locked->event_id,
                    'scanned_by' => $actor->id,
                    'status' => 'checked_in',
                    'checked_in_at' => $checkedInAt,
                    'client_mutation_id' => $mutationId,
                ];
                // Scoped idempotency identity (actor, event,
                // ticket, mutation) matching the composite unique
                // index; a bare mutation lookup could return
                // another actor's/ticket's check-in row.
                $identity = ['client_mutation_id' => $mutationId, 'scanned_by' => $actor->id, 'ticket_id' => $locked->id, 'event_id' => $locked->event_id];
                $checkIn = $mutationId
                    ? CheckIn::firstOrCreate($identity, $attrs)
                    : CheckIn::create($attrs);
            }

            $this->audit($locked, $actor, $options['audit_action'] ?? 'check_in', $method, array_filter([
                'scanned_at' => $scannedAt->toIso8601String(),
                'server_received_at' => now()->toIso8601String(),
                'client_mutation_id' => $options['client_mutation_id'] ?? null,
                'device_scan_id' => $options['device_scan_id'] ?? null,
            ]));

            return [
                'outcome' => 'checked_in',
                'ticket' => $locked,
                'check_in' => $checkIn,
                'reason' => null,
            ];
        })();
    }

    private function result(string $outcome, ?Ticket $ticket = null, ?string $reason = null): array
    {
        return ['outcome' => $outcome, 'ticket' => $ticket, 'check_in' => null, 'reason' => $reason];
    }

    /**
     * PRD step 288: rapid re-scans (3+ duplicate scans of one ticket
     * inside 10 seconds) are flagged as a fraud event for review.
     * Every duplicate scan is counted/audited; the fraud flag fires
     * once per window so a stuck scanner cannot flood the queue.
     */
    private function recordDuplicateScan(Ticket $ticket, User $actor, string $method, Carbon $scannedAt): void
    {
        DB::table('tickets')->where('id', $ticket->id)->update([
            'qr_code_scanned_count' => DB::raw('COALESCE(qr_code_scanned_count, 0) + 1'),
            'last_qr_scan_at' => $scannedAt,
        ]);

        $windowKey = 'qr-rapid-rescan:' . $ticket->id;
        $count = \Illuminate\Support\Facades\Cache::get($windowKey, 0) + 1;
        \Illuminate\Support\Facades\Cache::put($windowKey, $count, now()->addSeconds(10));

        $this->audit($ticket, $actor, 'check_in_duplicate_scan', $method, [
            'reason' => 'already_checked_in',
            'rapid_rescan_count_10s' => $count,
        ]);

        if ($count >= 3 && \Illuminate\Support\Facades\Cache::add($windowKey . ':flagged', true, now()->addSeconds(10))) {
            \App\Features\Fraud\Models\FraudEvent::create([
                'order_id' => $ticket->order_id,
                'user_id' => $ticket->user_id,
                'ticket_id' => $ticket->id,
                'event_id' => $ticket->event_id,
                'fraud_type' => 'duplicate_ticket',
                'risk_score' => 50,
                'risk_level' => \App\Features\Fraud\Models\FraudEvent::riskLevelForScore(50),
                'detection_method' => 'rule_based',
                'fraud_factors' => [['code' => 'rapid_qr_rescan', 'label' => 'Rapid QR re-scans (3+ in 10s)', 'points' => null]],
                'duplicate_ticket_info' => ['duplicate' => true, 'rapid_rescan_count_10s' => $count],
                'status' => 'pending',
                'source' => 'api',
                'automated_action_taken' => 'review',
                'detected_at' => now(),
            ]);
        }
    }

    private function audit(Ticket $ticket, User $actor, string $action, string $method, array $extra = []): void
    {
        // Best-effort: a poisoned audit insert must not 500 a
        // check-in that already landed (or a rejection verdict).
        try {
        AuditLog::create([
            'user_id' => $actor->id,
            'action' => $action,
            'target_type' => 'ticket',
            'target_id' => (string) $ticket->id,
            'metadata' => array_merge([
                'event_id' => (string) $ticket->event_id,
                'ticket_id' => $ticket->ticket_id,
                'attendee_name' => $ticket->attendee_name,
                'method' => $method,
            ], $extra),
            'ip_address' => request()?->ip(),
        ]);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('check_in audit failed', ['error' => $e->getMessage()]);
        }
    }
}
