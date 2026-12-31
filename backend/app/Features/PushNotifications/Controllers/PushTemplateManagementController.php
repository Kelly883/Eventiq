<?php

namespace App\Features\PushNotifications\Controllers;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\EmailNotifications\Services\SystemTemplateCatalog;
use App\Features\PushNotifications\Http\Resources\PushNotificationTemplateResource;
use App\Features\PushNotifications\Jobs\SendPushNotificationJob;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use App\Features\PushNotifications\Policies\PushTemplatePolicy;
use App\Features\PushNotifications\Requests\StorePushTemplateRequest;
use App\Features\PushNotifications\Requests\UpdatePushTemplateRequest;
use App\Http\Controllers\Controller;
use Illuminate\Database\QueryException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\Support\Facades\Cache;

class PushTemplateManagementController extends Controller
{
    private function policy(): PushTemplatePolicy
    {
        return new PushTemplatePolicy();
    }

    private function audit(string $action, ?PushNotificationTemplate $template, ?string $actorId, array $changes = []): void
    {
        try {
            app(AuditLogService::class)->log($action, 'push_template', $template?->id, $changes, $actorId);
        } catch (\Throwable) {
            // Audit failure must not break template management.
        }
    }

    public function index(Request $request): JsonResponse
    {
        if (! $this->policy()->viewAny($request->user())) {
            abort(403);
        }
        $validated = $request->validate([
            'search' => ['nullable', 'string', 'max:100'],
            'type' => ['nullable', 'string', 'max:50'],
            'is_active' => ['nullable', 'in:true,false,1,0'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);
        $templates = PushNotificationTemplate::query()
            ->when($validated['search'] ?? null, fn ($q, $search) => $q->where(fn ($w) => $w
                ->whereRaw("LOWER(name) LIKE ? ESCAPE '!'", [\App\Support\LikeSearch::pattern(strtolower($search))])
                ->orWhereRaw("LOWER(type) LIKE ? ESCAPE '!'", [\App\Support\LikeSearch::pattern(strtolower($search))])
                ->orWhereRaw("LOWER(title) LIKE ? ESCAPE '!'", [\App\Support\LikeSearch::pattern(strtolower($search))])))
            ->when($validated['type'] ?? null, fn ($q, $type) => $q->where('type', $type))
            ->when(isset($validated['is_active']), fn ($q) => $q->where(
                'is_active', filter_var($validated['is_active'], FILTER_VALIDATE_BOOLEAN)))
            ->latest()
            ->paginate($validated['per_page'] ?? 20);

        return response()->json([
            'success' => true,
            'data' => PushNotificationTemplateResource::collection($templates->items()),
            'meta' => [
                'total' => $templates->total(),
                'per_page' => $templates->perPage(),
                'current_page' => $templates->currentPage(),
                'last_page' => $templates->lastPage(),
            ],
            'links' => [
                'first' => $templates->url(1),
                'last' => $templates->url($templates->lastPage()),
                'prev' => $templates->previousPageUrl(),
                'next' => $templates->nextPageUrl(),
            ],
        ]);
    }

    public function show(Request $request, string $templateId): JsonResponse
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return response()->json(['success' => false, 'message' => 'Push template not found.'], 404);
        }
        if (! $this->policy()->view($request->user(), $template)) {
            abort(403);
        }

        return response()->json(['success' => true, 'data' => new PushNotificationTemplateResource($template)]);
    }

    public function store(StorePushTemplateRequest $request): JsonResponse
    {
        if (! $this->policy()->create($request->user())) {
            abort(403);
        }
        try {
            $template = PushNotificationTemplate::create($request->validated());
        } catch (QueryException) {
            return response()->json([
                'success' => false, 'message' => 'An active template of this type already exists.',
            ], 409);
        }
        $this->audit('push_template.created', $template, $request->user()?->id, [
            'type' => $template->type, 'name' => $template->name,
        ]);

        return response()->json([
            'success' => true, 'data' => new PushNotificationTemplateResource($template),
        ], 201);
    }

    public function update(UpdatePushTemplateRequest $request, string $templateId): JsonResponse
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return response()->json(['success' => false, 'message' => 'Push template not found.'], 404);
        }
        if (! $this->policy()->update($request->user(), $template)) {
            abort(403);
        }
        if ($template->is_system_template
            && isset($request->validated()['type'])
            && $request->validated()['type'] !== $template->type) {
            return response()->json([
                'success' => false, 'message' => 'System template type cannot be changed.',
            ], 403);
        }
        try {
            $template->update($request->validated());
        } catch (QueryException) {
            return response()->json([
                'success' => false, 'message' => 'An active template of this type already exists.',
            ], 409);
        }
        $this->audit('push_template.updated', $template, $request->user()?->id, [
            'type' => $template->type, 'fields' => array_keys($request->validated()),
        ]);

        return response()->json([
            'success' => true, 'data' => new PushNotificationTemplateResource($template->fresh()),
        ]);
    }

    /** PATCH /{id}/toggle-active {is_active?|isActive?} — flips when omitted. */
    public function toggleActive(Request $request, string $templateId): JsonResponse
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return response()->json(['success' => false, 'message' => 'Push template not found.'], 404);
        }
        if (! $this->policy()->update($request->user(), $template)) {
            abort(403);
        }
        $validated = $request->validate([
            'is_active' => ['sometimes', 'boolean'],
            'isActive' => ['sometimes', 'boolean'],
        ]);
        $target = $validated['is_active'] ?? $validated['isActive'] ?? ! $template->is_active;
        $template->update(['is_active' => $target]);
        $this->audit('push_template.toggled', $template, $request->user()?->id, ['is_active' => (bool) $target]);

        return response()->json([
            'success' => true, 'data' => new PushNotificationTemplateResource($template->fresh()),
        ]);
    }

    public function destroy(Request $request, string $templateId)
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return response()->json(['success' => false, 'message' => 'Push template not found.'], 404);
        }
        if ($template->is_system_template) {
            return response()->json([
                'success' => false, 'message' => 'System templates cannot be deleted.',
            ], 403);
        }
        if (! $this->policy()->delete($request->user(), $template)) {
            abort(403);
        }
        $template->delete();
        $this->audit('push_template.deleted', $template, $request->user()?->id, [
            'type' => $template->type, 'name' => $template->name,
        ]);

        return response()->noContent();
    }

    /**
     * POST /send-test {user_id, template_id?, title?, body?,
     *                  bypass_preferences?, idempotency_key?}
     * Also POST /{id}/send-test. Renders the template with sample
     * variables when template_id is given, queues ONE job for the user
     * (the job fans out to all devices — the old per-device dispatch
     * delivered N copies), dedupes repeats, audits, and respects the
     * recipient's preferences unless bypass_preferences is explicit.
     */
    public function sendTest(Request $request, ?string $templateId = null): JsonResponse
    {
        $validated = $request->validate([
            // No exists: rule — a nonexistent recipient is a 404
            // (PRD 341; the admin UI maps 404 to 'User not found'),
            // not a 422 validation error.
            'user_id' => ['required', 'string'],
            'template_id' => ['sometimes', 'nullable', 'string'],
            'title' => ['sometimes', 'nullable', 'string', 'max:65', 'not_regex:/<[^>]+>/'],
            'body' => ['sometimes', 'nullable', 'string', 'max:178', 'not_regex:/<[^>]+>/'],
            'bypass_preferences' => ['sometimes', 'boolean'],
            'idempotency_key' => ['sometimes', 'nullable', 'string', 'max:128'],
            'variables' => ['sometimes', 'nullable', 'array', 'max:50'],
            'variables.*' => ['nullable', function ($attr, $value, $fail) {
                if (!is_scalar($value) || strlen((string) $value) > 500) { $fail('Variable values must be scalars up to 500 characters.'); }
            }],
        ]);
        if (! $this->policy()->sendTest($request->user())) {
            abort(403);
        }
        // Overriding a recipient's notification preferences with
        // arbitrary test content is a superadmin action.
        if (($validated['bypass_preferences'] ?? false) && ! $request->user()->isSuperAdmin()) {
            return response()->json([
                'success' => false, 'message' => 'Only a superadmin can bypass notification preferences.',
            ], 403);
        }
        if (! Str::isUuid($validated['user_id']) || ! \App\Models\User::whereKey($validated['user_id'])->exists()) {
            return response()->json(['success' => false, 'message' => 'User not found.'], 404);
        }

        $template = null;
        $resolvedId = $templateId ?? ($validated['template_id'] ?? null);
        if ($resolvedId) {
            $template = $this->findTemplate($resolvedId);
            if (! $template) {
                return response()->json(['success' => false, 'message' => 'Push template not found.'], 404);
            }
        }

        if ($template) {
            $variables = ($validated['variables'] ?? [])
                + SystemTemplateCatalog::sampleVariables($template->type);
            $parts = $template->renderParts($variables);
            $title = $validated['title'] ?? $parts['title'];
            $body = $validated['body'] ?? $parts['body'];
        } else {
            $title = $validated['title'] ?? 'Test Notification';
            $body = $validated['body'] ?? 'This is a test notification.';
        }

        $deviceCount = PushNotificationDevice::where('user_id', $validated['user_id'])
            ->whereNull('deleted_at')->count();

        $dedupeKey = 'push-template-test:'.hash('sha256', implode('|', [
            $request->user()?->id ?? 'system', $validated['user_id'],
            (string) ($template?->id ?? ''), $title, $body,
            $request->header('X-Idempotency-Key') ?? ($validated['idempotency_key'] ?? (string) intdiv(time(), 60)),
        ]));
        if (! Cache::add($dedupeKey, true, now()->addMinutes(10))) {
            return response()->json([
                'success' => true,
                'message' => 'Test notification already queued (duplicate suppressed).',
                'data' => ['status' => 'duplicate', 'devices' => $deviceCount],
            ], 202);
        }

        if ($deviceCount > 0) {
            SendPushNotificationJob::dispatch(
                $validated['user_id'], $title, $body,
                ['test' => '1'] + ($template ? ['template_id' => (string) $template->id] : []),
                $template?->type,
                (bool) ($validated['bypass_preferences'] ?? false),
            );
        }
        $this->audit('push_template.test_sent', $template, $request->user()?->id, [
            'user_id' => $validated['user_id'], 'devices' => $deviceCount,
            'bypass_preferences' => (bool) ($validated['bypass_preferences'] ?? false),
        ]);

        return response()->json([
            'success' => true,
            'message' => 'Test notifications queued for '.$deviceCount.' device(s).',
            'data' => ['status' => 'queued', 'devices' => $deviceCount, 'title' => $title, 'body' => $body],
        ], 202);
    }

    /** UUID id: junk ids are a 404, never a Postgres cast 500. */
    private function findTemplate(mixed $templateId): ?PushNotificationTemplate
    {
        return $templateId !== null && Str::isUuid((string) $templateId)
            ? PushNotificationTemplate::find($templateId)
            : null;
    }
}
