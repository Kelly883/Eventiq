<?php

namespace App\Http\Controllers\Developer;

use App\Features\ApiKeys\Requests\StoreWebhookRequest;
use App\Features\ApiKeys\Resources\WebhookResource;
use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use App\Models\Webhook;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class WebhookController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $organizer = $request->user()?->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }
        $perPage = max(1, min((int) $request->query('per_page', 20), 100));
        $webhooks = Webhook::where('organizer_id', $organizer->id)
            ->withCount('deliveryLogs')
            ->latest()
            ->paginate($perPage);

        return response()->json([
            'data' => WebhookResource::collection($webhooks),
            'meta' => [
                'current_page' => $webhooks->currentPage(),
                'last_page' => $webhooks->lastPage(),
                'per_page' => $webhooks->perPage(),
                'total' => $webhooks->total(),
            ],
            'links' => [
                'first' => $webhooks->url(1),
                'last' => $webhooks->url($webhooks->lastPage()),
                'prev' => $webhooks->previousPageUrl(),
                'next' => $webhooks->nextPageUrl(),
            ],
        ], 200);
    }

    public function store(Request $request, StoreWebhookRequest $req): JsonResponse
    {
        $organizer = $request->user()?->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }

        $secret = Webhook::generateSecret();
        $webhook = new Webhook([
            'organizer_id' => $organizer->id,
            'url' => $req->validated('url'),
            'description' => $req->validated('description'),
            'subscribed_events' => $req->validated('subscribedEvents'),
            'status' => 'active',
            'timeout_seconds' => 10,
            'retry_policy' => ['max_attempts' => 5, 'backoff_seconds' => 60, 'max_failures' => 10],
        ]);
        $webhook->forceFill(['secret' => $secret])->save();

        $this->audit($request, 'webhook_created', $webhook, ['url' => $webhook->url, 'events' => $webhook->subscribed_events]);

        // Secret is returned exactly once, here; it is encrypted at rest
        // and hidden from every other serialization.
        return response()->json(array_merge(
            (new WebhookResource($webhook))->toArray($request),
            ['secret' => $secret, 'message' => 'Webhook created. Store the secret now — it will not be shown again.']
        ), 201);
    }

    public function rotateSecret(Request $request, string $id): JsonResponse
    {
        $webhook = $this->ownedWebhook($request, $id);
        if ($webhook instanceof JsonResponse) {
            return $webhook;
        }
        $secret = $webhook->rotateSecret();
        $this->audit($request, 'webhook_secret_rotated', $webhook, ['url' => $webhook->url]);

        return response()->json([
            'webhook' => new WebhookResource($webhook),
            'secret' => $secret,
            'warning' => 'This is the only time the new secret will be shown. Update your receiver now.',
        ]);
    }

    public function test(Request $request, string $id): JsonResponse
    {
        $webhook = $this->ownedWebhook($request, $id);
        if ($webhook instanceof JsonResponse) {
            return $webhook;
        }

        return response()->json($webhook->testEndpoint());
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        $webhook = $this->ownedWebhook($request, $id);
        if ($webhook instanceof JsonResponse) {
            return $webhook;
        }
        $this->authorize('delete', $webhook);
        $webhook->delete(); // soft delete: delivery history preserved
        $this->audit($request, 'webhook_deleted', $webhook, ['url' => $webhook->url]);

        return response()->json(null, 204);
    }

    private function ownedWebhook(Request $request, string $id): Webhook|JsonResponse
    {
        $organizer = $request->user()?->organizer;
        if (! $organizer) {
            return response()->json(['message' => 'Not an organizer account.'], 403);
        }

        return Webhook::where('organizer_id', $organizer->id)->findOrFail($id);
    }

    private function audit(Request $request, string $action, Webhook $webhook, array $metadata): void
    {
        // Best-effort audit: never 500 after the write landed
        // (a lost one-time secret cannot be re-shown).
        try {
            AuditLog::create([
                'user_id' => $request->user()->id,
                'action' => $action,
                'target_type' => Webhook::class,
                'target_id' => $webhook->id,
                'target_name' => $webhook->url,
                'status' => 'success',
                'source' => 'developer_portal',
                'ip_address' => $request->ip(),
                'compliance_classification' => 'internal',
                'retention_date' => now()->addYears(7),
                'metadata' => $metadata,
            ]);
        } catch (\Throwable $auditError) {
            \Illuminate\Support\Facades\Log::warning('audit log failed', ['error' => $auditError->getMessage()]);
        }
    }
}
