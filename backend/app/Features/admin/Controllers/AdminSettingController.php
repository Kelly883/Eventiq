<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Enums\SettingCategory;
use App\Features\admin\Models\AdminSettings;
use App\Features\admin\Resources\AdminSettingResource;
use App\Features\admin\Support\AdminPagination;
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
            ->when($validated['search'] ?? null, fn ($q, $search) => $q->where('setting_key', 'like', "%{$search}%"))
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

    /** PUT /api/admin/settings/{key} — editable settings only, value validated by value_type. */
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

        $value = $this->validateValue($setting->value_type ?: 'json', $validated['settingValue']);
        $oldValue = $setting->typedValue();

        $setting->forceFill([
            'setting_value' => $value,
            'description' => $validated['description'] ?? $setting->description,
            'last_modified_by' => $request->user()->id,
            'last_modified_at' => now(),
        ])->save();

        $this->auditLogService->log('admin_setting_changed', 'setting', $setting->id, [
            'setting_key' => $setting->setting_key,
            'oldValue' => $oldValue,
            'newValue' => $value,
        ], $request->user()->id);

        $setting->load('lastModifiedBy:id,name');

        return response()->json(['data' => (new AdminSettingResource($setting))->toArray($request)]);
    }

    private function validateValue(string $valueType, mixed $value): mixed
    {
        $fail = fn (string $message) => throw ValidationException::withMessages(['settingValue' => [$message]]);

        return match ($valueType) {
            'string' => is_string($value) ? $value : $fail('Value must be a string.'),
            'number' => is_numeric($value) ? $value + 0 : $fail('Value must be a number.'),
            'boolean' => is_bool($value) ? $value : $fail('Value must be a boolean.'),
            default => is_array($value) ? $value : $fail('Value must be a JSON object/array.'),
        };
    }
}
