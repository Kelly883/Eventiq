<?php

namespace App\Features\EmailNotifications\Controllers;

use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Features\EmailNotifications\Policies\EmailTemplatePolicy;
use App\Features\EmailNotifications\Requests\StoreEmailTemplateRequest;
use App\Features\EmailNotifications\Requests\UpdateEmailTemplateRequest;
use App\Features\EmailNotifications\Resources\EmailTemplateResource;
use App\Features\EmailNotifications\Services\EmailTemplateService;
use App\Features\EmailNotifications\Services\HtmlSanitizer;
use App\Http\Controllers\Controller;
use Illuminate\Database\QueryException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class EmailTemplateController extends Controller
{
    public function __construct(private EmailTemplateService $templateService)
    {
    }

    private function policy(): EmailTemplatePolicy
    {
        return new EmailTemplatePolicy();
    }

    /** Bigint id: junk ids are a 404, never a Postgres cast 500. */
    private function findTemplate(mixed $templateId): ?EmailTemplate
    {
        return $templateId !== null && ctype_digit((string) $templateId)
            ? EmailTemplate::query()->find($templateId)
            : null;
    }

    private function notFound(): JsonResponse
    {
        return response()->json(['success' => false, 'message' => 'Email template not found.'], 404);
    }

    public function index(Request $request): JsonResponse
    {
        if (! $this->policy()->viewAny($request->user())) {
            abort(403);
        }
        $validated = $request->validate([
            'filter.type' => ['nullable', 'string', 'max:50'],
            'filter.is_active' => ['nullable', 'in:true,false,1,0'],
            'filter.search' => ['nullable', 'string', 'max:100'],
            'type' => ['nullable', 'string', 'max:50'],
            'is_active' => ['nullable', 'in:true,false,1,0'],
            'search' => ['nullable', 'string', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $type = $validated['filter']['type'] ?? $validated['type'] ?? null;
        $isActive = $validated['filter']['is_active'] ?? $validated['is_active'] ?? null;
        $search = $validated['filter']['search'] ?? $validated['search'] ?? null;

        $templates = EmailTemplate::query()
            ->when($type, fn ($q) => $q->where('type', $type))
            ->when($isActive !== null, fn ($q) => $q->where('is_active', filter_var($isActive, FILTER_VALIDATE_BOOLEAN)))
            ->when($search, fn ($q) => $q->where(fn ($w) => $w
                ->whereRaw("LOWER(name) LIKE ? ESCAPE '!'", [\App\Support\LikeSearch::pattern(strtolower($search))])
                ->orWhereRaw("LOWER(type) LIKE ? ESCAPE '!'", [\App\Support\LikeSearch::pattern(strtolower($search))])
                ->orWhereRaw("LOWER(subject) LIKE ? ESCAPE '!'", [\App\Support\LikeSearch::pattern(strtolower($search))])))
            ->orderByDesc('created_at')
            ->paginate($validated['per_page'] ?? 20);

        return response()->json([
            'success' => true,
            'data' => EmailTemplateResource::collection($templates->items()),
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
            return $this->notFound();
        }
        if (! $this->policy()->view($request->user(), $template)) {
            abort(403);
        }

        return response()->json(['success' => true, 'data' => new EmailTemplateResource($template)]);
    }

    /** Sanitized preview for a sandboxed iframe (srcdoc). */
    public function preview(Request $request, string $templateId): JsonResponse
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return $this->notFound();
        }
        if (! $this->policy()->view($request->user(), $template)) {
            abort(403);
        }
        $rendered = $template->renderParts(
            \App\Features\EmailNotifications\Services\SystemTemplateCatalog::sampleVariables($template->type)
        );

        return response()->json([
            'success' => true,
            'data' => [
                'id' => $template->id,
                'subject' => $rendered['subject'],
                'preview_html' => HtmlSanitizer::clean($rendered['html']),
                'sandbox' => true,
            ],
        ])->header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:")
            ->header('X-Content-Type-Options', 'nosniff');
    }

    public function store(StoreEmailTemplateRequest $request): JsonResponse
    {
        if (! $this->policy()->create($request->user())) {
            abort(403);
        }
        try {
            $result = $this->templateService->save($request->validated());
        } catch (QueryException) {
            return response()->json([
                'success' => false,
                'message' => 'An active template of this type already exists.',
            ], 409);
        }
        $this->templateService->audit('email_template.created', $result['template'], $request->user()?->id, [
            'type' => $result['template']->type, 'name' => $result['template']->name,
        ]);

        return response()->json([
            'success' => true,
            'data' => new EmailTemplateResource($result['template']),
            'warnings' => $result['warnings'],
            'errors' => $result['errors'],
        ], 201);
    }

    public function update(UpdateEmailTemplateRequest $request, string $templateId): JsonResponse
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return $this->notFound();
        }
        if (! $this->policy()->update($request->user(), $template)) {
            abort(403);
        }
        // System templates cannot be deleted; renaming their type
        // would orphan the transactional lookup just as surely.
        if ($template->is_system_template
            && isset($request->validated()['type'])
            && $request->validated()['type'] !== $template->type) {
            return response()->json([
                'success' => false, 'message' => 'System template type cannot be changed.',
            ], 403);
        }
        $before = $template->only(['name', 'type', 'subject', 'from_name', 'from_email', 'is_active']);
        try {
            $result = $this->templateService->save($request->validated(), $template);
        } catch (QueryException) {
            return response()->json([
                'success' => false,
                'message' => 'An active template of this type already exists.',
            ], 409);
        }
        $changed = [];
        foreach ($before as $field => $old) {
            $new = $result['template']->{$field};
            if ($old !== $new) {
                $changed[$field] = ['old' => $old, 'new' => $new];
            }
        }
        if (array_key_exists('html_body', $request->validated()) || array_key_exists('mjml_body', $request->validated())) {
            $changed['body'] = ['old' => '[redacted]', 'new' => '[redacted]'];
        }
        $this->templateService->audit('email_template.updated', $result['template'], $request->user()?->id, $changed);

        return response()->json([
            'success' => true,
            'data' => new EmailTemplateResource($result['template']),
            'warnings' => $result['warnings'],
            'errors' => $result['errors'],
        ]);
    }

    /** PATCH /{id}/toggle-active {is_active?} — flips when omitted. */
    public function toggleActive(Request $request, string $templateId): JsonResponse
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return $this->notFound();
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
        $this->templateService->audit('email_template.toggled', $template, $request->user()?->id, [
            'is_active' => (bool) $target,
        ]);

        return response()->json(['success' => true, 'data' => new EmailTemplateResource($template->fresh())]);
    }

    public function destroy(Request $request, string $templateId): JsonResponse
    {
        $template = $this->findTemplate($templateId);
        if (! $template) {
            return $this->notFound();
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
        $this->templateService->audit('email_template.deleted', $template, $request->user()?->id, [
            'type' => $template->type, 'name' => $template->name,
        ]);

        return response()->json(null, 204);
    }

    /**
     * POST /send-test {template_id, recipient_email}
     * Aliases: POST /{id}/send-test {email}; idempotency via
     * X-Idempotency-Key header or idempotency_key body field.
     */
    public function sendTest(Request $request, ?string $templateId = null): JsonResponse
    {
        $validated = $request->validate([
            'template_id' => [$templateId ? 'sometimes' : 'required', 'integer'],
            'recipient_email' => ['sometimes', 'required_without:email', 'email', 'max:255', 'not_regex:/[\r\n]/'],
            'email' => ['sometimes', 'required_without:recipient_email', 'email', 'max:255', 'not_regex:/[\r\n]/'],
            'idempotency_key' => ['sometimes', 'nullable', 'string', 'max:128'],
            // Bounded like the store path (max 100) plus per-key /
            // per-value caps: an unbounded variables array was
            // rendered/queued whole, bounded only by post_max_size.
            'variables' => ['sometimes', 'nullable', 'array', 'max:100',
                function (string $attribute, mixed $value, \Closure $fail) {
                    if (! is_array($value)) {
                        return;
                    }
                    $leaves = 0;
                    $walk = function (array $items, int $depth) use (&$walk, &$leaves, $fail) {
                        if ($depth > 3) {
                            $fail('The variables may not be nested more than 3 levels deep.');

                            return;
                        }
                        foreach ($items as $key => $item) {
                            if (is_string($key) && strlen($key) > 128) {
                                $fail('Variable names may not exceed 128 characters.');

                                return;
                            }
                            if (is_array($item)) {
                                if (count($item) > 100) {
                                    $fail('The variables may not contain more than 100 entries per level.');

                                    return;
                                }
                                $walk($item, $depth + 1);
                            } else {
                                $leaves++;
                                if ($leaves > 100) {
                                    $fail('The variables may not contain more than 100 values.');

                                    return;
                                }
                                if (! is_scalar($item) && $item !== null) {
                                    $fail('Variable values must be scalar.');

                                    return;
                                }
                                if (is_string($item) && strlen($item) > 1000) {
                                    $fail('Variable values may not exceed 1000 characters.');

                                    return;
                                }
                            }
                        }
                    };
                    $walk($value, 1);
                }],
        ]);
        $template = $this->findTemplate($templateId ?? $validated['template_id']);
        if (! $template) {
            return $this->notFound();
        }
        if (! $this->policy()->sendTest($request->user(), $template)) {
            abort(403);
        }
        try {
            $result = $this->templateService->sendTest(
                $template,
                $validated['recipient_email'] ?? $validated['email'],
                $request->user()?->id,
                $request->header('X-Idempotency-Key') ?? ($validated['idempotency_key'] ?? null),
                $validated['variables'] ?? [],
            );
        } catch (\Throwable $e) {
            return response()->json([
                'success' => false, 'message' => 'Failed to send test email.',
            ], 500);
        }

        return response()->json([
            'success' => true,
            'message' => $result['status'] === 'duplicate'
                ? 'Test email already queued (duplicate suppressed).'
                : 'Test email queued',
            'data' => ['status' => $result['status'], 'subject' => $result['subject']],
        ]);
    }
}
