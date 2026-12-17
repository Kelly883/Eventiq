<?php

namespace App\Models;

use App\Models\Concerns\UserPreference;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Casts\Attribute;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Validation\Rule;

class AccessibilityPreference extends Model
{
    use HasFactory, HasUuids, SoftDeletes, UserPreference;

    protected $keyType = 'string';

    /** Single source of truth for defaults (model, controllers, factory). */
    public const DEFAULTS = [
        'font_size' => 16,
        'high_contrast' => false,
        'screen_reader_optimized' => false,
        'focus_indicator_enhanced' => false,
        'motion_reduced' => false,
        'line_height' => 1.5,
        'letter_spacing' => 0.0,
        'word_spacing' => 0.0,
        'color_blindness_mode' => 'none',
    ];

    public const COLOR_BLINDNESS_MODES = ['none', 'protanopia', 'deuteranopia', 'tritanopia'];

    protected $fillable = [
        'user_id',
        'font_size',
        'high_contrast',
        'screen_reader_optimized',
        'focus_indicator_enhanced',
        'motion_reduced',
        'line_height',
        'letter_spacing',
        'word_spacing',
        'color_blindness_mode',
    ];

    // Defaults on the instance too, so a partial create reports correct
    // values in memory without needing refresh().
    protected $attributes = self::DEFAULTS;

    /*
     * Accessors cast on read but store the raw value on write, so model
     * validation sees exactly what the caller passed ('banana', true,
     * 18.5, ...) instead of a cast-laundered version of it.
     */
    protected function fontSize(): Attribute
    {
        return Attribute::make(
            get: fn ($value) => $value === null ? null : (int) $value,
            set: fn ($value) => $value,
        );
    }

    protected function lineHeight(): Attribute
    {
        return Attribute::make(
            get: fn ($value) => $value === null ? null : (float) $value,
            set: fn ($value) => $value,
        );
    }

    protected function letterSpacing(): Attribute
    {
        return Attribute::make(
            get: fn ($value) => $value === null ? null : (float) $value,
            set: fn ($value) => $value,
        );
    }

    protected function wordSpacing(): Attribute
    {
        return Attribute::make(
            get: fn ($value) => $value === null ? null : (float) $value,
            set: fn ($value) => $value,
        );
    }

    protected function highContrast(): Attribute
    {
        return $this->booleanAttribute();
    }

    protected function screenReaderOptimized(): Attribute
    {
        return $this->booleanAttribute();
    }

    protected function focusIndicatorEnhanced(): Attribute
    {
        return $this->booleanAttribute();
    }

    protected function motionReduced(): Attribute
    {
        return $this->booleanAttribute();
    }

    private function booleanAttribute(): Attribute
    {
        return Attribute::make(
            get: fn ($value) => (bool) $value,
            set: fn ($value) => $value,
        );
    }

    protected function prepareForValidation(): void
    {
        if (is_string($this->getAttributes()['color_blindness_mode'] ?? null)) {
            $this->attributes['color_blindness_mode'] =
                strtolower(trim($this->attributes['color_blindness_mode']));
        }
    }

    protected static function preferenceRules(): array
    {
        // Reject booleans for numeric fields: PHP/Laravel numeric checks
        // would otherwise accept some of them after casting.
        $notBool = function (string $attribute, $value, \Closure $fail) {
            if (is_bool($value)) {
                $fail("The {$attribute} field must be a number.");
            }
        };

        return [
            'user_id' => 'required|string|exists:users,id',
            'font_size' => ['required', $notBool, 'integer', 'min:12', 'max:24'],
            'high_contrast' => 'required|boolean',
            'screen_reader_optimized' => 'required|boolean',
            'focus_indicator_enhanced' => 'required|boolean',
            'motion_reduced' => 'required|boolean',
            'line_height' => ['required', $notBool, 'numeric', 'min:1.0', 'max:2.0'],
            'letter_spacing' => ['required', $notBool, 'numeric', 'min:0', 'max:0.2'],
            'word_spacing' => ['required', $notBool, 'numeric', 'min:0', 'max:0.2'],
            'color_blindness_mode' => ['required', 'string', Rule::in(self::COLOR_BLINDNESS_MODES)],
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function isHighContrast(): bool
    {
        return (bool) $this->high_contrast;
    }

    public function isMotionReduced(): bool
    {
        return (bool) $this->motion_reduced;
    }

    public function isScreenReaderOptimized(): bool
    {
        return (bool) $this->screen_reader_optimized;
    }

    public function isFocusIndicatorEnhanced(): bool
    {
        return (bool) $this->focus_indicator_enhanced;
    }

    public function getFontMultiplier(): float
    {
        return match (true) {
            $this->font_size <= 14 => 0.875,
            $this->font_size <= 18 => 1.0,
            default => 1.25,
        };
    }

    /**
     * CSS custom properties the frontend can apply verbatim
     * (element.style.setProperty for each entry), instead of re-deriving
     * them from the raw preference fields.
     *
     * @return array<string, string>
     */
    public function cssVariables(): array
    {
        return [
            '--a11y-font-size' => $this->font_size . 'px',
            '--a11y-font-multiplier' => (string) $this->getFontMultiplier(),
            '--a11y-line-height' => (string) $this->line_height,
            '--a11y-letter-spacing' => $this->letter_spacing . 'em',
            '--a11y-word-spacing' => $this->word_spacing . 'em',
            '--a11y-focus-indicator-width' => $this->focus_indicator_enhanced ? '3px' : '2px',
            '--a11y-motion-duration' => $this->motion_reduced ? '0ms' : '200ms',
        ];
    }

    /** Alias of cssVariables(): the values to apply, for call-site readability. */
    public function applyCssVariables(): array
    {
        return $this->cssVariables();
    }

    // Named with* because highContrast()/motionReduced() are attribute accessors.
    public function scopeWithHighContrast(Builder $query): Builder
    {
        return $query->where('high_contrast', true);
    }

    public function scopeWithReducedMotion(Builder $query): Builder
    {
        return $query->where('motion_reduced', true);
    }

    public function toArray(): array
    {
        return [
            'id' => $this->id,
            'userId' => (string) $this->user_id,
            'fontSize' => (int) $this->font_size,
            'highContrast' => (bool) $this->high_contrast,
            'screenReaderOptimized' => (bool) $this->screen_reader_optimized,
            'focusIndicatorEnhanced' => (bool) $this->focus_indicator_enhanced,
            'motionReduced' => (bool) $this->motion_reduced,
            'lineHeight' => (float) $this->line_height,
            'letterSpacing' => (float) $this->letter_spacing,
            'wordSpacing' => (float) $this->word_spacing,
            'colorBlindnessMode' => $this->color_blindness_mode,
            'createdAt' => $this->created_at?->toIso8601String(),
            'updatedAt' => $this->updated_at?->toIso8601String(),
            'deletedAt' => $this->deleted_at?->toIso8601String(),
        ];
    }
}
