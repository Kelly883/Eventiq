<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Enums\SettingCategory;
use App\Features\admin\Models\AdminSettings;
use App\Features\admin\Resources\AdminSettingResource;
use App\Features\admin\Support\AdminApprovalService;
use App\Features\admin\Support\AdminPagination;
use App\Features\admin\Support\PlatformSettings;
use App\Models\AdminApprovalRequest;
use App\Support\LikeSearch;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class AdminSettingController extends Controller
{
    public function __construct(private AuditLogService $auditLogService)
    {
    }

    /** GET /api/admin/settings?category=platform */
    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'category' => ['nullable', Rule::enum(SettingCategory::class)],
            'search' => ['nullable', 'string', 'max:255'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $settings = AdminSettings::query()
            ->with('lastModifiedBy:id,name')
            ->when($validated['category'] ?? null, fn ($q, $category) => $q->byCategory($category))
            ->when($validated['search'] ?? null, fn ($q, $search) => $q->whereRaw(LikeSearch::clause('setting_key'), [LikeSearch::pattern($search)]))
            ->orderBy('category')->orderBy('setting_key')
            ->paginate(AdminPagination::perPage($validated['perPage'] ?? $validated['per_page'] ?? null, 100));

        return AdminPagination::response(
            $settings,
            fn (AdminSettings $setting) => (new AdminSettingResource($setting))->toArray($request)
        );
    }

    /** GET /api/admin/settings/{key} */
    public function show(Request $request, string $key): JsonResponse
    {
        $setting = AdminSettings::with('lastModifiedBy:id,name')->byKey($key)->firstOrFail();

        return response()->json(['data' => (new AdminSettingResource($setting))->toArray($request)]);
    }

    /**
     * PUT /api/admin/settings/{key} — editable settings only.
     * Values are validated semantically per key (ranges, formats,
     * cross-field fraud thresholds), not just by type: commission
     * -1000 or review >= auto-block are 422s. Destructive changes
     * (maintenance on, commission/currency change, fraud weakening,
     * notifications off) are maker-checker: 202 pending a second
     * admin; everything else applies immediately.
     */
    public function update(Request $request, string $key): JsonResponse
    {
        $validated = $request->validate([
            'settingValue' => ['present'],
            'description' => ['sometimes', 'nullable', 'string', 'max:1000'],
        ]);

        $setting = AdminSettings::byKey($key)->firstOrFail();

        if (! $setting->is_editable) {
            return response()->json(['message' => 'This setting is not editable.'], 422);
        }

        $value = $this->validateValue($setting, $validated['settingValue']);
        $oldValue = $setting->typedValue();

        if ($this->isDestructiveChange($setting->setting_key, $oldValue, $value)) {
            $approval = app(AdminApprovalService::class)->request(
                AdminApprovalRequest::TYPE_SETTING_CHANGE,
                $request->user(),
                'setting',
                (string) $setting->id,
                [
                    'key' => $setting->setting_key,
                    'value' => $value,
                    'old_value' => $oldValue,
                    'description' => $validated['description'] ?? null,
                ],
                'Destructive setting change: '.$setting->setting_key,
            );

            return response()->json([
                'message' => 'This setting change requires second admin approval',
                'requires_second_approval' => true,
                'approval' => $approval->toPublicArray(),
                'data' => (new AdminSettingResource($setting->load('lastModifiedBy:id,name')))->toArray($request),
            ], 202);
        }

        $setting->forceFill([
            'setting_value' => $value,
            'description' => $validated['description'] ?? $setting->description,
            'last_modified_by' => $request->user()->id,
            'last_modified_at' => now(),
        ])->save();
        PlatformSettings::forget($setting->setting_key);

        $this->auditLogService->log('admin_setting_changed', 'setting', $setting->id, [
            'setting_key' => $setting->setting_key,
            'oldValue' => $oldValue,
            'newValue' => $value,
        ], $request->user()->id);

        $setting->load('lastModifiedBy:id,name');

        return response()->json(['data' => (new AdminSettingResource($setting))->toArray($request)]);
    }

    /**
     * Changes that can take the platform down, move money, blind
     * alerting, or weaken fraud defence need a second admin.
     * Recovery-direction changes (maintenance off, notifications
     * back on, fraud thresholds tightened) apply immediately.
     */
    private function isDestructiveChange(string $key, mixed $old, mixed $new): bool
    {
        return match ($key) {
            'platform.maintenance_mode' => $new === true && $old !== true,
            'payments.platform_commission_percentage',
            'payments.default_currency' => $new !== $old,
            'notifications.push_enabled',
            'notifications.email_enabled' => $new === false && $old !== false,
            // Raising a fraud threshold weakens defence.
            'fraud.auto_block_threshold',
            'fraud.review_threshold' => is_numeric($new) && is_numeric($old) && $new > $old,
            // Shortening audit retention destroys evidence sooner;
            // redirecting the support mailbox is a phishing lever.
            // Both are maker-checker like the other destructive keys.
            'system.audit_retention_days' => is_numeric($new) && is_numeric($old) && $new < $old,
            'platform.support_email' => $new !== $old,
            default => false,
        };
    }

    private function validateValue(AdminSettings $setting, mixed $value): mixed
    {
        $fail = fn (string $message) => throw ValidationException::withMessages(['settingValue' => [$message]]);
        $valueType = $setting->value_type ?: 'json';

        $typed = match ($valueType) {
            'string' => is_string($value) ? $value : $fail('Value must be a string.'),
            'number' => is_numeric($value) ? $value + 0 : $fail('Value must be a number.'),
            'boolean' => is_bool($value) ? $value : $fail('Value must be a boolean.'),
            default => is_array($value) ? $value : $fail('Value must be a JSON object/array.'),
        };

        // Semantic rules per known key.
        switch ($setting->setting_key) {
            case 'payments.platform_commission_percentage':
                if ($typed < 0 || $typed > 100) {
                    $fail('Commission percentage must be between 0 and 100.');
                }
                break;
            case 'fraud.auto_block_threshold':
            case 'fraud.review_threshold':
                if ($typed < 0 || $typed > 100) {
                    $fail('Fraud threshold must be between 0 and 100.');
                }
                $review = $setting->setting_key === 'fraud.review_threshold'
                    ? $typed
                    : PlatformSettings::number('fraud.review_threshold', 40);
                $block = $setting->setting_key === 'fraud.auto_block_threshold'
                    ? $typed
                    : PlatformSettings::number('fraud.auto_block_threshold', 70);
                if ($review >= $block) {
                    $fail('Review threshold must be below the auto-block threshold.');
                }
                break;
            case 'payments.default_currency':
                if (! preg_match('/^[A-Z]{3}$/', (string) $typed)) {
                    $fail('Currency must be a 3-letter ISO code (e.g. NGN).');
                }
                break;
            case 'platform.support_email':
                if (! filter_var($typed, FILTER_VALIDATE_EMAIL)) {
                    $fail('Support email must be a valid email address.');
                }
                break;
            case 'platform.name':
                if (trim((string) $typed) === '' || strlen((string) $typed) > 100) {
                    $fail('Platform name must be 1-100 characters.');
                }
                break;
            case 'system.audit_retention_days':
                if ($typed < 30 || $typed > 36500) {
                    $fail('Audit retention must be between 30 and 36500 days.');
                }
                break;
            default:
                if ($valueType === 'string' && strlen((string) $typed) > 1000) {
                    $fail('Value must be at most 1000 characters.');
                }
                if (is_array($typed) && strlen((string) json_encode($typed)) > 10000) {
                    $fail('Value must be at most 10000 bytes when encoded.');
                }
                if ($valueType === 'number' && ! is_finite((float) $typed)) {
                    $fail('Value must be a finite number.');
                }
        }

        return $typed;
    }
}
