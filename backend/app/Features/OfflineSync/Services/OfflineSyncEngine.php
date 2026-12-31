<?php

namespace App\Features\OfflineSync\Services;

use App\Features\CheckIn\Models\CheckIn;
use App\Features\CheckIn\Policies\CheckInPolicy;
use App\Features\Checkout\Models\Ticket;
use App\Features\OfflineSync\Models\OfflineSyncInboxItem;
use App\Models\Event;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Offline inbox: queued client operations applied server-side.
 * Supported op: check_in (payload {ticket_id|ticket_code, event_id?,
 * scanned_at?}). Application is idempotent per client_mutation_id;
 * a ticket already checked in by a different mutation is a conflict
 * carrying server state, not a silent success.
 */
class OfflineSyncEngine
{
    public function enqueue(string $clientId, string $opType, string $entityId, string $clientMutationId, array $payload, ?array $clientContext = null): OfflineSyncInboxItem
    {
        // Upsert by unique idempotency key. If already exists, do nothing.
        try {
            return $this->firstOrCreateItem($clientId, $opType, $entityId, $clientMutationId, $payload, $clientContext);
        } catch (\Illuminate\Database\UniqueConstraintViolationException) {
            // Concurrent enqueue of the same mutation won the
            // idempotency unique race; return its row.
            return OfflineSyncInboxItem::query()
                ->where('client_id', $clientId)->where('op_type', $opType)
                ->where('entity_id', $entityId)->where('client_mutation_id', $clientMutationId)
                ->firstOrFail();
        }
    }

    private function firstOrCreateItem(string $clientId, string $opType, string $entityId, string $clientMutationId, array $payload, ?array $clientContext): OfflineSyncInboxItem
    {
        return OfflineSyncInboxItem::query()->firstOrCreate(
            [
                'client_id' => $clientId,
                'op_type' => $opType,
                'entity_id' => $entityId,
                'client_mutation_id' => $clientMutationId,
            ],
            [
                'status' => 'queued',
                'attempts' => 0,
                'payload' => $payload,
                'client_context' => $clientContext,
            ]
        );
    }

    /**
     * Delete queued/conflicted/failed operations whose owning device no
     * longer exists. Applied rows are kept for audit/idempotency.
     *
     * OWNERSHIP CONTRACT (audit 2026-12-30 #12/#13): the inbox has
     * no user column, so this cannot scope by owner. Callers MUST
     * only pass tokens for device rows they have just deleted as
     * the owner (or operator-pruned); naming another user's token
     * here destroys their queued offline operations.
     */
    public function purgeDeviceOperations(array $clientIds): int
    {
        $clientIds = array_values(array_filter(array_map('strval', $clientIds)));
        if ($clientIds === []) {
            return 0;
        }

        return OfflineSyncInboxItem::query()
            ->whereIn('client_id', $clientIds)
            ->whereNotIn('status', ['applied'])
            ->delete();
    }

    public function applyDueQueue(int $limit = 50, ?string $deviceToken = null, ?User $actor = null): array
    {
        $results = [];
        $processed = 0;
        $lastId = 0;
        $chunkSize = max(1, (int) config('offline_sync.apply_batch_size', 25));

        while ($processed < $limit) {
            $batchLimit = min($chunkSize, $limit - $processed);
            $items = OfflineSyncInboxItem::query()
                ->where('id', '>', $lastId)
                ->whereIn('status', ['queued', 'conflict'])
                ->when(
                    $deviceToken !== null,
                    fn ($q) => $q->where('client_id', $deviceToken)
                )
                ->where(function ($q) {
                    $q->whereNull('next_retry_at')->orWhere('next_retry_at', '<=', now());
                })
                ->orderBy('id')
                ->limit($batchLimit)
                ->get();

            if ($items->isEmpty()) {
                break;
            }

            foreach ($items as $item) {
                $results[] = $this->applySingle($item, $actor);
                $lastId = (int) $item->id;
                $processed++;
            }
        }

        Log::info('OfflineSyncEngine::applyDueQueue processed due operations', [
            'limit' => $limit,
            'chunk_size' => $chunkSize,
            'processed' => $processed,
        ]);

        return $results;
    }

    public function applySingle(OfflineSyncInboxItem $item, ?User $actor = null): array
    {
        // Autocommit conditional claim, no DB::transaction +
        // lockForUpdate (aborts SQLSTATE 25P02 on the Neon pooler,
        // and the operation itself - check-in - is autocommit by
        // design). The claim UPDATE only lands from the observed
        // status/attempts, so concurrent appliers cannot both run
        // the operation; only the claimer finalizes the row
        // (conditional on its claimed attempts value). A crash
        // mid-apply leaves 'processing' with the attempt counted;
        // the operation is idempotent per client_mutation_id, so a
        // later apply re-runs it safely.
        \App\Support\AbortedConnectionGuard::clear('offline_sync.apply', $actor?->id !== null ? (string) $actor->id : null);
        $locked = OfflineSyncInboxItem::query()->where('id', $item->id)->first();
        if (! $locked) {
            return ['status' => 'missing'];
        }
        if ($locked->status === 'applied') {
            return ['status' => 'applied_noop', 'id' => $locked->id, 'idempotency' => $this->idempotency($locked)];
        }

        $claimedAttempts = (int) $locked->attempts + 1;
        $claimed = OfflineSyncInboxItem::query()->where('id', $locked->id)
            ->where('status', $locked->status)
            ->where('attempts', $locked->attempts)
            ->update([
                'status' => 'processing',
                'attempts' => $claimedAttempts,
                'updated_at' => now(),
            ]);
        if ($claimed !== 1) {
            $fresh = OfflineSyncInboxItem::query()->where('id', $item->id)->first();
            if ($fresh && $fresh->status === 'applied') {
                return ['status' => 'applied_noop', 'id' => $fresh->id, 'idempotency' => $this->idempotency($fresh)];
            }

            return ['status' => 'conflict', 'id' => $item->id, 'idempotency' => $this->idempotency($fresh ?? $locked),
                'error' => 'Operation is already being applied.'];
        }
        $locked->status = 'processing';
        $locked->attempts = $claimedAttempts;

        try {
            $result = $this->applyOperation($locked, $actor);

            OfflineSyncInboxItem::query()->where('id', $locked->id)
                ->where('status', 'processing')->where('attempts', $claimedAttempts)
                ->update([
                    'status' => $result['status'] === 'conflict' ? 'conflict' : 'applied',
                    'applied_at' => $result['status'] === 'conflict' ? null : now(),
                    'server_state' => isset($result['server_state']) ? json_encode($result['server_state']) : null,
                    'error_message' => $result['error'] ?? null,
                    // Conflict is terminal for this mutation (server
                    // wins); do not retry it on every apply-due.
                    'next_retry_at' => $result['status'] === 'conflict'
                        ? now()->addYears(10)
                        : null,
                    'updated_at' => now(),
                ]);

            return array_merge(['id' => $locked->id, 'idempotency' => $this->idempotency($locked)], $result);
        } catch (\Throwable $e) {
            OfflineSyncInboxItem::query()->where('id', $locked->id)
                ->where('status', 'processing')->where('attempts', $claimedAttempts)
                ->update([
                    'status' => 'failed',
                    'error_message' => $e->getMessage(),
                    'updated_at' => now(),
                ]);

            return ['status' => 'failed', 'id' => $locked->id, 'idempotency' => $this->idempotency($locked), 'error' => $e->getMessage()];
        }
    }

    private function idempotency(OfflineSyncInboxItem $item): array
    {
        return [
            'client_id' => $item->client_id,
            'op_type' => $item->op_type,
            'entity_id' => $item->entity_id,
            'client_mutation_id' => $item->client_mutation_id,
        ];
    }

    private function applyOperation(OfflineSyncInboxItem $item, ?User $actor): array
    {
        return match ($item->op_type) {
            'check_in' => $this->applyCheckIn($item, $actor),
            default => throw new \InvalidArgumentException("Unsupported offline operation: {$item->op_type}"),
        };
    }

    private function applyCheckIn(OfflineSyncInboxItem $item, ?User $actor): array
    {
        if ($actor === null) {
            throw new \RuntimeException('Check-in operations require an authorized actor.');
        }

        $payload = $item->payload ?? [];

        $ticket = $this->resolveTicket($item, $payload);
        if (!$ticket) {
            return [
                'status' => 'conflict',
                'error' => 'Ticket not found.',
                'server_state' => ['ticketId' => (string) $item->entity_id, 'status' => 'not_found'],
            ];
        }

        // Idempotent replay, scoped to (actor, event, ticket):
        // only THIS actor's mutation for THIS ticket is a noop.
        // Another actor's mutation id is invisible; this actor
        // reusing the id for a different ticket/event conflicts
        // instead of silently succeeding against the wrong ticket.
        if (Schema::hasTable('check_ins')) {
            $existing = CheckIn::where('client_mutation_id', $item->client_mutation_id)
                ->where('scanned_by', $actor->id)
                ->first();
            if ($existing) {
                $payloadEventId = $payload['event_id'] ?? $ticket->event_id;
                $sameScope = (string) $existing->ticket_id === (string) $ticket->id
                    && (! isset($existing->event_id)
                        || (string) $existing->event_id === (string) $payloadEventId);
                if (! $sameScope) {
                    return [
                        'status' => 'conflict',
                        'error' => 'client_mutation_id was already used for a different check-in.',
                        'server_state' => ['ticketId' => (string) $ticket->id, 'reason' => 'idempotency_conflict'],
                    ];
                }
                return [
                    'status' => 'applied_noop',
                    'server_state' => [
                        'ticketId' => (string) $existing->ticket_id,
                        'checkedInAt' => $existing->checked_in_at?->toIso8601String(),
                    ],
                ];
            }
        }

        // One shared check-in path: fraud hold (ticket or order),
        // selected-event match, ended-by-end-date at scan time,
        // conditional duplicate guard and audit all live in
        // CheckInService, identical to every other door surface.
        $scannedAt = isset($payload['scanned_at'])
            ? Carbon::parse($payload['scanned_at'])
            : now();

        $outcome = app(\App\Features\CheckIn\Services\CheckInService::class)->checkIn($ticket, $actor, [
            'selected_event_id' => $payload['event_id'] ?? null,
            'scanned_at' => $scannedAt,
            'device_checked_in_at' => $scannedAt,
            'device_scan_id' => $item->client_mutation_id,
            'client_mutation_id' => $item->client_mutation_id,
            'method' => 'offline_inbox',
        ]);

        if ($outcome['outcome'] === 'forbidden') {
            throw new \RuntimeException('Actor is not authorized to check in tickets for this event.');
        }

        if ($outcome['outcome'] !== 'checked_in') {
            $fresh = $outcome['ticket']?->fresh() ?? $ticket;
            $error = match ($outcome['outcome']) {
                'duplicate' => 'Ticket already checked in.',
                'invalid_status' => $fresh->status === 'void' ? 'Ticket is void.' : ($outcome['reason'] ?? 'Ticket is not valid for check-in.'),
                default => $outcome['reason'] ?? 'Check-in conflict.',
            };

            return [
                'status' => 'conflict',
                'error' => $error,
                'server_state' => array_merge($this->serverState($fresh), [
                    'reason' => $outcome['outcome'],
                ]),
            ];
        }

        return [
            'status' => 'applied',
            'server_state' => $this->serverState($outcome['ticket']->fresh()),
        ];
    }

    private function resolveTicket(OfflineSyncInboxItem $item, array $payload): ?Ticket
    {
        $ticketId = $payload['ticket_id'] ?? null;
        $ticketCode = $payload['ticket_code'] ?? null;

        // Current signed QR payload (v2: / legacy CBC): verify
        // signature + nonce before trusting the embedded id. The
        // exact stored-payload match below is only a fallback.
        if (is_string($ticketCode)) {
            $signed = app(\App\Features\CheckIn\Services\CheckInService::class)
                ->resolveSignedQrPayload($ticketCode);
            if ($signed) {
                return $signed;
            }
        }

        // Legacy Laravel Crypt QR payload.
        if (is_string($ticketCode) && (str_starts_with($ticketCode, 'ey') || strlen($ticketCode) > 60)) {
            try {
                $decoded = json_decode(Crypt::decryptString($ticketCode), true);
                if ($decoded && isset($decoded['ticket_id'], $decoded['event_id'])) {
                    $expected = hash_hmac('sha256', "{$decoded['event_id']}-{$decoded['ticket_id']}", config('app.key'));
                    if (hash_equals($expected, $decoded['signature'] ?? '')) {
                        return \Illuminate\Support\Str::isUuid((string) $decoded['ticket_id'])
                            ? Ticket::find($decoded['ticket_id'])
                            : Ticket::resolveByCode((string) $decoded['ticket_id']);
                    }
                }
            } catch (\Throwable) {
                // Fall through to id/code lookup below.
            }
        }

        // UUID PK only ever compared with a UUID (PG cast 500s on
        // TCK- codes); human codes resolve case-insensitively.
        if ($ticketId) {
            return Ticket::resolveByCode((string) $ticketId);
        }

        if ($ticketCode) {
            return Ticket::where('qr_code_data', $ticketCode)->first()
                ?? Ticket::resolveByCode((string) $ticketCode);
        }

        return Ticket::resolveByCode((string) $item->entity_id)
            ?? Ticket::where('qr_code_data', $item->entity_id)->first();
    }

    private function serverState(Ticket $ticket): array
    {
        return [
            'ticketId' => (string) $ticket->id,
            'status' => $ticket->status,
            'checkedInAt' => $ticket->checked_in_at?->toIso8601String(),
            'updatedAt' => $ticket->updated_at?->toIso8601String(),
        ];
    }
}
