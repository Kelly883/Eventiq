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

        ['error' => $error] = $this->syncService->resolveDevice($request);
        if ($error !== null) {
            return [null, response()->json($error['body'], $error['status'])];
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
        $data = $request->validate([
            'client_id' => ['nullable', 'string', 'max:128'],
            'op_type' => ['required', 'string', 'in:check_in'],
            'entity_id' => ['required', 'string', 'uuid'],
            'client_mutation_id' => ['required', 'string', 'max:128'],
            'payload' => ['required', 'array', 'max:50'],
            'client_context' => ['nullable', 'array', 'max:50'],
        ]);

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
}
