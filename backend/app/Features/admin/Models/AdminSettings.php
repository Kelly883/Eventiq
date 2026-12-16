<?php

namespace App\Features\admin\Models;

use App\Features\admin\Enums\SettingCategory;
use App\Features\admin\Enums\SettingValueType;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Str;

class AdminSettings extends Model
{
    use HasFactory;

    public $incrementing = false;
    protected $keyType = 'string';

    protected static function boot(): void
    {
        parent::boot();

        static::creating(function (AdminSettings $setting) {
            if (empty($setting->{$setting->getKeyName()})) {
                $setting->{$setting->getKeyName()} = (string) Str::uuid();
            }
        });

        static::saving(function (AdminSettings $setting) {
            if ($setting->category !== null && SettingCategory::tryFrom((string) $setting->category) === null) {
                throw new \InvalidArgumentException("Invalid setting category: {$setting->category}");
            }
            if (! empty($setting->value_type) && SettingValueType::tryFrom((string) $setting->value_type) === null) {
                throw new \InvalidArgumentException("Invalid setting value_type: {$setting->value_type}");
            }
        });
    }

    protected $table = 'admin_settings';

    protected $fillable = [
        'id',
        'setting_key',
        'setting_value',
        'value_type',
        'description',
        'category',
        'is_editable',
        'last_modified_by',
        'last_modified_at',
    ];

    protected $casts = [
        'setting_value' => 'array',
        'is_editable' => 'boolean',
        'last_modified_at' => 'datetime',
    ];

    protected static function newFactory(): \Database\Factories\AdminSettingsFactory
    {
        return \Database\Factories\AdminSettingsFactory::new();
    }

    /**
     * The typed value: scalar for string/number/boolean settings,
     * array for json settings. Stored JSON-encoded in setting_value.
     */
    public function typedValue(): mixed
    {
        $value = $this->setting_value;
        $type = $this->value_type ?: 'json';

        return match ($type) {
            'number' => is_numeric($value) ? $value + 0 : $value,
            'boolean' => is_bool($value) ? $value : filter_var($value, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) ?? $value,
            'string' => is_scalar($value) ? (string) $value : $value,
            default => $value,
        };
    }

    public function lastModifiedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'last_modified_by');
    }

    public function scopeByCategory($query, string $category)
    {
        return $query->where('category', $category);
    }

    public function scopeEditable($query)
    {
        return $query->where('is_editable', true);
    }

    public function scopeByKey($query, string $key)
    {
        return $query->where('setting_key', $key);
    }
}
