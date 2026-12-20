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

class LanguagePreference extends Model
{
    use HasFactory, HasUuids, SoftDeletes, UserPreference;

    protected $keyType = 'string';

    protected $table = 'localization_preferences';

    /** Single source of truth for defaults (model, controllers, factory). */
    public const DEFAULTS = [
        'language' => 'en',
        'region' => 'US',
        'date_format' => 'MM/DD/YYYY',
        'time_format' => '12-hour',
        'currency' => 'USD',
        'number_format' => 'period',
        'rtl_enabled' => false,
    ];

    public const SUPPORTED_LANGUAGES = [
        'en', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ar', 'he', 'ur',
        'zh', 'ja', 'ko', 'hi', 'bn', 'tr', 'pl', 'nl', 'sv', 'da',
        'fi', 'no', 'cs', 'el', 'th', 'vi', 'id', 'ms', 'fil',
    ];

    /**
     * Languages written right-to-left. Wider than the supported list on
     * purpose: detectRTL() must answer correctly for codes that are not
     * (yet) selectable preferences — fa (Persian), ps (Pashto), yi
     * (Yiddish), dv (Divehi), ckb (Sorani Kurdish), sd (Sindhi).
     */
    public const RTL_LANGUAGES = ['ar', 'he', 'ur', 'fa', 'ps', 'yi', 'dv', 'ckb', 'sd'];

    /** Currencies accepted by the API (controller list + NGN, the platform's payout currency). */
    public const SUPPORTED_CURRENCIES = [
        'USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'CNY', 'INR', 'MXN',
        'BRL', 'RUB', 'KRW', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'TRY',
        'ZAR', 'SGD', 'HKD', 'NZD', 'NGN',
    ];

    /** ISO 3166-1 alpha-2 region codes (PRD 296: ZZ/QQ etc. are not regions). */
    public const SUPPORTED_REGIONS = [
        'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT',
        'AU', 'AW', 'AX', 'AZ', 'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI',
        'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS', 'BT', 'BV', 'BW', 'BY',
        'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
        'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM',
        'DO', 'DZ', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK',
        'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL',
        'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
        'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR',
        'IS', 'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN',
        'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS',
        'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
        'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW',
        'MX', 'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP',
        'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM',
        'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
        'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM',
        'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF',
        'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW',
        'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
        'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
    ];

    public const DATE_FORMATS = ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'];

    public const TIME_FORMATS = ['12-hour', '24-hour'];

    public const NUMBER_FORMATS = ['comma', 'period'];

    protected $fillable = [
        'user_id',
        'language',
        'region',
        'date_format',
        'time_format',
        'currency',
        'number_format',
        'rtl_enabled',
    ];

    protected $attributes = self::DEFAULTS;

    /*
     * Normalising mutators: store the canonical form so validation, RTL
     * detection and lookups all see the same value regardless of how the
     * caller spelled it ('AR-EG', 'ar_eg', ' us ', 'usd', ...).
     */
    protected function language(): Attribute
    {
        return Attribute::make(
            set: fn ($value) => is_string($value) ? self::normalizeLanguageCode($value) : $value,
        );
    }

    protected function region(): Attribute
    {
        return Attribute::make(
            set: fn ($value) => is_string($value) ? strtoupper(trim($value)) : $value,
        );
    }

    protected function currency(): Attribute
    {
        return Attribute::make(
            set: fn ($value) => is_string($value) ? strtoupper(trim($value)) : $value,
        );
    }

    protected function rtlEnabled(): Attribute
    {
        return Attribute::make(
            get: fn ($value) => (bool) $value,
            set: fn ($value) => $value,
        );
    }

    protected function prepareForValidation(): void
    {
        // rtl_enabled is derived from the language, never trusted from
        // input; derive it after the boolean rule has had its say is not
        // possible here, so validation of a garbage rtl_enabled still
        // fails in preferenceRules() before this value is persisted.
        $language = $this->getAttributes()['language'] ?? null;
        if (is_string($language)) {
            $this->attributes['language'] = self::normalizeLanguageCode($language);
        }

        // Laravel skips non-implicit rules for '' even with nullable, so
        // reject empty region/currency explicitly (null remains allowed).
        $empty = [];
        foreach (['region', 'currency'] as $field) {
            if (($this->getAttributes()[$field] ?? null) === '') {
                $empty[$field] = ["The {$field} field must not be empty."];
            }
        }
        if ($empty !== []) {
            throw \Illuminate\Validation\ValidationException::withMessages($empty);
        }
    }

    protected static function preferenceRules(): array
    {
        return [
            'user_id' => 'required|string|exists:users,id',
            // The in: list is authoritative (fil is 3 letters, so no size rule).
            'language' => ['required', 'string', Rule::in(self::SUPPORTED_LANGUAGES)],
            'region' => ['nullable', 'string', Rule::in(self::SUPPORTED_REGIONS)],
            'date_format' => ['required', 'string', Rule::in(self::DATE_FORMATS)],
            'time_format' => ['required', 'string', Rule::in(self::TIME_FORMATS)],
            'currency' => ['nullable', 'string', Rule::in(self::SUPPORTED_CURRENCIES)],
            'number_format' => ['required', 'string', Rule::in(self::NUMBER_FORMATS)],
            'rtl_enabled' => 'required|boolean',
        ];
    }

    protected static function booted(): void
    {
        // Derive rtl_enabled from the (normalised) language on every save.
        // Registered after the trait's saving hook, so input validation
        // (including a garbage rtl_enabled) runs first.
        static::saving(function ($model) {
            $model->attributes['rtl_enabled'] = self::isRtlLanguageCode($model->language);
        });
    }

    /**
     * Canonical language code: trimmed, lowercased, region/script subtag
     * stripped ('AR-EG' / 'ar_eg' / ' zh-Hans ' -> 'ar' / 'ar' / 'zh').
     * Null/empty in, null out.
     */
    public static function normalizeLanguageCode(?string $code): ?string
    {
        if ($code === null) {
            return null;
        }
        $code = strtolower(trim(str_replace('_', '-', $code)));
        if ($code === '') {
            return null;
        }

        return explode('-', $code)[0];
    }

    /** Whether a language code (any spelling) is written right-to-left. */
    public static function isRtlLanguageCode(?string $code): bool
    {
        $normalized = self::normalizeLanguageCode($code);

        return $normalized !== null && in_array($normalized, self::RTL_LANGUAGES, true);
    }

    /** @return string[] */
    public static function supportedLanguages(): array
    {
        return self::SUPPORTED_LANGUAGES;
    }

    /** @return string[] */
    public static function rtlLanguages(): array
    {
        return self::RTL_LANGUAGES;
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /**
     * RTL check. With no argument, checks this preference's language;
     * pass a code to check that code instead (any spelling, null-safe).
     */
    public function detectRTL(?string $code = null): bool
    {
        return self::isRtlLanguageCode($code ?? $this->language);
    }

    public function isRTL(): bool
    {
        return $this->detectRTL();
    }

    /** @deprecated Alias of isRTL(); rtl_enabled is always derived from the language. */
    public function shouldUseRTL(): bool
    {
        return $this->isRTL();
    }

    public function isRtlLanguage(): bool
    {
        return $this->isRTL();
    }

    public function isPreferredLanguage(?string $lang): bool
    {
        $normalized = self::normalizeLanguageCode($lang);

        return $normalized !== null && $normalized === self::normalizeLanguageCode($this->language);
    }

    public function getLocaleCode(): string
    {
        $language = self::normalizeLanguageCode($this->language) ?? 'en';

        return $this->region
            ? $language . '-' . strtoupper($this->region)
            : $language;
    }

    // Named forLanguage because language() is the attribute accessor.
    public function scopeForLanguage(Builder $query, string $code): Builder
    {
        return $query->where('language', self::normalizeLanguageCode($code));
    }

    public function scopeRtl(Builder $query): Builder
    {
        return $query->where('rtl_enabled', true);
    }

    public function toArray(): array
    {
        return [
            'id' => $this->id,
            'userId' => (string) $this->user_id,
            'language' => $this->language,
            'region' => $this->region,
            'dateFormat' => $this->date_format,
            'timeFormat' => $this->time_format,
            'currency' => $this->currency,
            'numberFormat' => $this->number_format,
            'rtlEnabled' => (bool) $this->rtl_enabled,
            'createdAt' => $this->created_at?->toIso8601String(),
            'updatedAt' => $this->updated_at?->toIso8601String(),
            'deletedAt' => $this->deleted_at?->toIso8601String(),
        ];
    }
}
