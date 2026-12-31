<?php

namespace App\Features\OfflineSync\Controllers;

use App\Features\OfflineSync\Services\OfflineSyncEngine;
use App\Features\OfflineSync\Services\OfflineSyncService;
use Illuminate\Http\Request;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Validator;

class OfflineSyncController
{
    public function __construct(private OfflineSyncService $syncService)
    {
    }

    /**
     * Canonical unified sync endpoint (protocol v2):
     * GET /offline-sync/tickets
     */
    public function sync(Request $request)
    {
        $result = $this->syncService->sync($request);

        return response()->json($result['body'], $result['status']);
    }

    /**
     * Deprecated alias kept for older clients; delegates to the same
     * unified implementation and returns the identical v2 envelope.
     * GET /me/tickets/for-offline-sync
     */
    public function getTicketsForOfflineSync(Request $request)
    {
        return $this->sync($request);
    }

    /**
     * Validate the device token format and authorize the device
     * (ownership + secret) for inbox operations. Returns
     * [deviceToken, errorResponse|null].
     */
    private function authorizeDevice(Request $request): array
    {
        $data = ['X-Device-Token' => $request->header('X-Device-Token')];

        Validator::make($data, [
            'X-Device-Token' => ['required', 'string', 'regex:/^[a-f0-9]{64}$/i'],
        ])->validate();

        ['device' => $device, 'error' => $error] = $this->syncService->resolveDevice($request);
        if ($error !== null) {
            return [null, response()->json($error['body'], $error['status'])];
        }

        // Audit #48: disabling offline sync must revoke the inbox
        // path too, not only sync() -- otherwise a compromised
        // device keeps enqueueing/applying check-ins after the
        // owner disables it.
        if (! $device->offline_enabled) {
            return [null, response()->json([
                'message' => 'Offline sync is disabled for this device.',
                'reason' => 'offline_disabled',
            ], 403)];
        }

        return [strtolower($data['X-Device-Token']), null];
    }

    public function enqueue(Request $request)
    {
        [$deviceToken, $error] = $this->authorizeDevice($request);
        if ($error !== null) {
            return $error;
        }

        // PRD 295: only the operation the engine can apply, bounded
        // ids/payload — junk ops must not accumulate in the inbox.
        // Audit #47: payload is the check_in schema the engine
        // actually reads (ticket_id/ticket_code/event_id/
        // scanned_at), each value length-capped, unknown keys
        // rejected; client_context is byte/depth/node bounded.
        // Previously only the top-level key count was capped, so
        // arbitrarily nested/large JSON landed in the inbox.
        $data = $request->validate([
            'client_id' => ['nullable', 'string', 'max:128'],
            'op_type' => ['required', 'string', 'in:check_in'],
            'entity_id' => ['required', 'string', 'uuid'],
            'client_mutation_id' => ['required', 'string', 'max:128'],
            'payload' => ['required', 'array', 'max:4'],
            'payload.ticket_id' => ['sometimes', 'nullable', 'string', 'max:128'],
            'payload.ticket_code' => ['sometimes', 'nullable', 'string', 'max:2048'],
            'payload.event_id' => ['sometimes', 'nullable', 'integer', 'min:1'],
            'payload.scanned_at' => ['sometimes', 'nullable', 'string', 'max:64', 'date'],
            'client_context' => ['nullable', 'array', 'max:20'],
        ]);

        // validated() strips unknown nested keys, so check the raw
        // payload keys to reject (not silently store) junk fields.
        $unknownPayloadKeys = array_diff(
            array_keys((array) $request->input('payload', [])),
            ['ticket_id', 'ticket_code', 'event_id', 'scanned_at']
        );
        if ($unknownPayloadKeys !== []
            || ! $this->isBoundedJson($data['payload'], 4096)
            || (isset($data['client_context']) && ! $this->isBoundedJson($data['client_context'], 2048))) {
            return response()->json([
                'message' => 'The payload is too large or contains unsupported fields.',
                'errors' => ['payload' => ['Payload must contain only ticket_id, ticket_code, event_id and scanned_at within size limits.']],
            ], 422);
        }

        if (isset($data['client_id']) && strtolower($data['client_id']) !== $deviceToken) {
            return response()->json([
                'message' => 'The client_id must match the X-Device-Token header.',
            ], 422);
        }

        $payloadTicket = $data['payload']['ticket_id'] ?? null;
        if ($payloadTicket !== null && strtolower((string) $payloadTicket) !== strtolower($data['entity_id'])) {
            return response()->json(['message' => 'Payload ticket_id must match entity_id.'], 422);
        }
        $engine = new OfflineSyncEngine();
        $item = $engine->enqueue(
            $deviceToken,
            $data['op_type'],
            $data['entity_id'],
            $data['client_mutation_id'],
            $data['payload'],
            Arr::get($data, 'client_context')
        );

        return response()->json([
            'id' => $item->id,
            'status' => $item->status,
            'idempotency' => [
                'client_id' => $item->client_id,
                'op_type' => $item->op_type,
                'entity_id' => $item->entity_id,
                'client_mutation_id' => $item->client_mutation_id,
            ],
        ]);
    }

    public function applyDue(Request $request)
    {
        [$deviceToken, $error] = $this->authorizeDevice($request);
        if ($error !== null) {
            return $error;
        }

        $request->validate(['limit' => ['nullable', 'integer', 'min:1', 'max:200']]);
        $limit = (int) $request->query('limit', 50);
        $engine = new OfflineSyncEngine();
        // Only apply operations queued by the caller's own device,
        // authorized as the device owner for domain checks.
        $results = $engine->applyDueQueue($limit, $deviceToken, $request->user());

        return response()->json(['results' => $results]);
    }

    /**
     * Byte-size, depth and node-count bound for client-supplied
     * JSON stored in the offline inbox (audit #47).
     */
    private function isBoundedJson(array $value, int $maxBytes): bool
    {
        $encoded = json_encode($value);
        if ($encoded === false || strlen($encoded) > $maxBytes) {
            return false;
        }
        $nodes = 0;
        $walk = function ($item, int $depth) use (&$walk, &$nodes): bool {
            if ($depth > 3 || ++$nodes > 100) {
                return false;
            }
            if (is_string($item)) {
                return strlen($item) <= 2048;
            }
            if (is_array($item)) {
                if (count($item) > 20) {
                    return false;
                }
                foreach ($item as $key => $child) {
                    if (is_string($key) && strlen($key) > 64) {
                        return false;
                    }
                    if (! $walk($child, $depth + 1)) {
                        return false;
                    }
                }
            }

            return is_scalar($item) || $item === null || is_array($item);
        };

        return $walk($value, 0);
    }
}
