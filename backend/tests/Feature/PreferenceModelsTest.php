<?php

namespace Tests\Feature;

use App\Models\AccessibilityPreference;
use App\Models\LanguagePreference;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;

class PreferenceModelsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();
    }

    public function test_get_or_create_restores_soft_deleted_accessibility_preference_keeping_values(): void
    {
        $user = User::factory()->create();
        $pref = AccessibilityPreference::getOrCreateForUser($user->id);
        $pref->update(['font_size' => 20]);
        $pref->delete();
        $this->assertSoftDeleted($pref);

        $restored = AccessibilityPreference::getOrCreateForUser($user->id);

        $this->assertSame($pref->id, $restored->id);
        $this->assertFalse($restored->trashed());
        $this->assertSame(20, $restored->font_size); // previous values kept, not reset
        $this->assertSame(1, AccessibilityPreference::withTrashed()->where('user_id', $user->id)->count());
    }

    public function test_get_or_create_restores_soft_deleted_language_preference_keeping_values(): void
    {
        $user = User::factory()->create();
        $pref = LanguagePreference::getOrCreateForUser($user->id);
        $pref->update(['language' => 'fr']);
        $pref->delete();

        $restored = LanguagePreference::getOrCreateForUser($user->id);

        $this->assertSame($pref->id, $restored->id);
        $this->assertFalse($restored->trashed());
        $this->assertSame('fr', $restored->language);
    }

    public function test_get_or_create_is_race_safe_when_concurrent_insert_wins(): void
    {
        $user = User::factory()->create();
        $inserted = false;

        // Simulate a concurrent request inserting between our existence
        // check and our insert: the unique violation must be caught and
        // the winner's row returned instead of an exception.
        AccessibilityPreference::creating(function () use ($user, &$inserted) {
            if ($inserted) {
                return;
            }
            $inserted = true;
            DB::table('accessibility_preferences')->insert(array_merge(
                AccessibilityPreference::DEFAULTS,
                [
                    'id' => (string) Str::uuid(),
                    'user_id' => $user->id,
                    'font_size' => 22,
                    'created_at' => now(),
                    'updated_at' => now(),
                ]
            ));
        });

        $pref = AccessibilityPreference::getOrCreateForUser($user->id);

        $this->assertTrue($inserted);
        $this->assertSame(22, $pref->font_size);
        $this->assertSame(1, AccessibilityPreference::where('user_id', $user->id)->count());
    }

    public function test_get_or_create_rejects_null_and_unknown_user(): void
    {
        try {
            AccessibilityPreference::getOrCreateForUser(null);
            $this->fail('Expected ValidationException for null user id');
        } catch (ValidationException $e) {
            $this->assertArrayHasKey('user_id', $e->errors());
        }

        $this->expectException(ValidationException::class);
        LanguagePreference::getOrCreateForUser((string) Str::uuid());
    }

    public function test_duplicate_create_gives_friendly_validation_error(): void
    {
        $user = User::factory()->create();
        AccessibilityPreference::getOrCreateForUser($user->id);

        try {
            AccessibilityPreference::create(['user_id' => $user->id]);
            $this->fail('Expected ValidationException on duplicate create');
        } catch (ValidationException $e) {
            $this->assertArrayHasKey('user_id', $e->errors());
        }
    }

    public function test_filipino_language_can_be_saved(): void
    {
        $user = User::factory()->create();
        $pref = LanguagePreference::getOrCreateForUser($user->id);
        $pref->update(['language' => 'fil']);

        $this->assertSame('fil', $pref->fresh()->language);
        $this->assertFalse($pref->fresh()->rtl_enabled);
    }

    public function test_language_normalization(): void
    {
        $this->assertSame('ar', LanguagePreference::normalizeLanguageCode('AR-EG'));
        $this->assertSame('ar', LanguagePreference::normalizeLanguageCode(' ar_eg '));
        $this->assertSame('zh', LanguagePreference::normalizeLanguageCode('zh-Hans'));
        $this->assertSame('fil', LanguagePreference::normalizeLanguageCode('FIL'));
        $this->assertNull(LanguagePreference::normalizeLanguageCode(''));
        $this->assertNull(LanguagePreference::normalizeLanguageCode(null));

        $user = User::factory()->create();
        $pref = LanguagePreference::getOrCreateForUser($user->id);
        $pref->update(['language' => 'AR-EG', 'region' => ' eg ', 'currency' => 'usd']);

        $fresh = $pref->fresh();
        $this->assertSame('ar', $fresh->language);
        $this->assertSame('EG', $fresh->region);
        $this->assertSame('USD', $fresh->currency);
        $this->assertTrue($fresh->rtl_enabled);
        $this->assertTrue($fresh->isPreferredLanguage('Ar-eg'));
        $this->assertFalse($fresh->isPreferredLanguage(null));
    }

    public function test_detect_rtl_covers_variants_and_unsupported_rtl_languages(): void
    {
        $pref = new LanguagePreference(['language' => 'en']);

        foreach (['ar', 'he', 'ur', 'fa', 'ps', 'yi', 'dv', 'ckb', 'sd', 'AR', 'ar-EG', 'fa_IR'] as $code) {
            $this->assertTrue($pref->detectRTL($code), "expected RTL for {$code}");
            $this->assertTrue(LanguagePreference::isRtlLanguageCode($code), "expected RTL for {$code}");
        }
        foreach (['en', 'fr', 'fil', '', null] as $code) {
            $this->assertFalse($pref->detectRTL($code), 'expected LTR for ' . var_export($code, true));
        }

        $pref->language = 'he';
        $this->assertTrue($pref->detectRTL());
        $this->assertTrue($pref->isRTL());
        $this->assertTrue($pref->shouldUseRTL());
    }

    public function test_boolean_fields_reject_garbage(): void
    {
        $user = User::factory()->create();
        $pref = AccessibilityPreference::getOrCreateForUser($user->id);

        foreach (['banana', 2, 'yes'] as $bad) {
            try {
                $pref->update(['high_contrast' => $bad]);
                $this->fail('Expected ValidationException for high_contrast=' . var_export($bad, true));
            } catch (ValidationException $e) {
                $this->assertArrayHasKey('high_contrast', $e->errors());
            }
        }
        $this->assertFalse($pref->fresh()->high_contrast);
    }

    public function test_region_currency_and_empty_values_rejected_at_model_level(): void
    {
        $user = User::factory()->create();
        $pref = LanguagePreference::getOrCreateForUser($user->id);

        foreach ([
            ['region' => 'USA!!'],
            ['region' => ''],
            ['region' => 'U1'],
            ['currency' => 'BTC-XXX'],
            ['currency' => 'BTC'],
            ['currency' => ''],
            ['language' => 'zz'],
            ['language' => ''],
        ] as $bad) {
            try {
                $pref->update($bad);
                $this->fail('Expected ValidationException for ' . json_encode($bad));
            } catch (ValidationException $e) {
                $this->assertNotEmpty($e->errors());
            }
        }

        $accessibility = AccessibilityPreference::getOrCreateForUser($user->id);
        try {
            $accessibility->update(['color_blindness_mode' => '']);
            $this->fail('Expected ValidationException for empty color_blindness_mode');
        } catch (ValidationException $e) {
            $this->assertArrayHasKey('color_blindness_mode', $e->errors());
        }
    }

    public function test_numeric_fields_reject_booleans_and_non_integers(): void
    {
        $user = User::factory()->create();
        $pref = AccessibilityPreference::getOrCreateForUser($user->id);

        foreach ([
            ['line_height' => true],
            ['font_size' => true],
            ['font_size' => 18.5],
            ['font_size' => 'abc'],
            ['letter_spacing' => false],
        ] as $bad) {
            try {
                $pref->update($bad);
                $this->fail('Expected ValidationException for ' . json_encode($bad));
            } catch (ValidationException $e) {
                $this->assertNotEmpty($e->errors());
            }
        }
    }

    public function test_validation_exception_carries_all_errors(): void
    {
        $user = User::factory()->create();
        $pref = AccessibilityPreference::getOrCreateForUser($user->id);

        try {
            $pref->update(['font_size' => 99, 'high_contrast' => 'banana', 'line_height' => 9]);
            $this->fail('Expected ValidationException');
        } catch (ValidationException $e) {
            $this->assertArrayHasKey('font_size', $e->errors());
            $this->assertArrayHasKey('high_contrast', $e->errors());
            $this->assertArrayHasKey('line_height', $e->errors());
        }
    }

    public function test_api_validation_returns_422_with_all_errors(): void
    {
        $user = User::factory()->create();

        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/users/me/accessibility-preferences/update', [
                'fontSize' => 100,
                'highContrast' => 'banana',
            ])
            ->assertStatus(422)
            ->assertJsonStructure(['errors' => ['fontSize', 'highContrast']]);

        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/users/me/language-preferences/update', [
                'language' => 'fil',
                'currency' => 'NGN',
            ])
            ->assertOk()
            ->assertJsonPath('language', 'fil')
            ->assertJsonPath('currency', 'NGN');

        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/users/me/language-preferences/update', ['language' => 'AR-EG'])
            ->assertOk()
            ->assertJsonPath('language', 'ar')
            ->assertJsonPath('rtlEnabled', true);
    }

    public function test_factories_work_with_states(): void
    {
        $accessibility = AccessibilityPreference::factory()->highContrast()->reducedMotion()->create();
        $this->assertTrue($accessibility->high_contrast);
        $this->assertTrue($accessibility->motion_reduced);
        $this->assertNotNull($accessibility->user);

        $rtl = LanguagePreference::factory()->rtl()->create();
        $this->assertSame('ar', $rtl->language);
        $this->assertTrue($rtl->rtl_enabled);

        $filipino = LanguagePreference::factory()->filipino()->create();
        $this->assertSame('fil', $filipino->language);
    }

    public function test_reset_to_defaults_and_css_variables(): void
    {
        $user = User::factory()->create();
        $pref = AccessibilityPreference::getOrCreateForUser($user->id);
        $pref->update([
            'font_size' => 20,
            'high_contrast' => true,
            'motion_reduced' => true,
            'line_height' => 1.8,
        ]);

        $vars = $pref->cssVariables();
        $this->assertSame('20px', $vars['--a11y-font-size']);
        $this->assertSame('1.25', $vars['--a11y-font-multiplier']);
        $this->assertSame('0ms', $vars['--a11y-motion-duration']);
        $this->assertSame($vars, $pref->applyCssVariables());

        $pref->resetToDefaults();
        $fresh = $pref->fresh();
        $this->assertSame(16, $fresh->font_size);
        $this->assertFalse($fresh->high_contrast);
        $this->assertSame(1.5, $fresh->line_height);
        $this->assertSame('none', $fresh->color_blindness_mode);

        $language = LanguagePreference::getOrCreateForUser($user->id);
        $language->update(['language' => 'ar', 'currency' => 'EUR']);
        $language->resetToDefaults();
        $this->assertSame('en', $language->fresh()->language);
        $this->assertFalse($language->fresh()->rtl_enabled);
    }

    public function test_user_id_cannot_be_reassigned(): void
    {
        $user = User::factory()->create();
        $other = User::factory()->create();
        $pref = AccessibilityPreference::getOrCreateForUser($user->id);

        try {
            $pref->update(['user_id' => $other->id]);
            $this->fail('Expected ValidationException on user_id reassignment');
        } catch (ValidationException $e) {
            $this->assertArrayHasKey('user_id', $e->errors());
        }
        $this->assertSame($user->id, $pref->fresh()->user_id);

        $language = LanguagePreference::getOrCreateForUser($user->id);
        $this->expectException(ValidationException::class);
        $language->forceFill(['user_id' => $other->id])->save();
    }

    public function test_partial_create_has_correct_in_memory_defaults(): void
    {
        $user = User::factory()->create();

        $accessibility = AccessibilityPreference::create(['user_id' => $user->id]);
        $this->assertSame(16, $accessibility->font_size);
        $this->assertSame(1.5, $accessibility->line_height);
        $this->assertSame('none', $accessibility->color_blindness_mode);
        $this->assertFalse($accessibility->high_contrast);

        $language = LanguagePreference::create(['user_id' => $user->id]);
        $this->assertSame('en', $language->language);
        $this->assertSame('US', $language->region);
        $this->assertSame('USD', $language->currency);
    }

    public function test_to_array_iso_timestamps_deleted_at_and_types(): void
    {
        $user = User::factory()->create();
        $pref = AccessibilityPreference::getOrCreateForUser($user->id);

        $array = $pref->toArray();
        $this->assertSame(16, $array['fontSize']);
        $this->assertSame(1.5, $array['lineHeight']);
        $this->assertSame(0.0, $array['letterSpacing']);
        $this->assertNull($array['deletedAt']);
        $this->assertMatchesRegularExpression('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/', $array['createdAt']);

        $pref->delete();
        $this->assertNotNull($pref->toArray()['deletedAt']);

        // Raw attribute types are cast on read.
        $language = LanguagePreference::getOrCreateForUser($user->id);
        $this->assertIsBool($language->rtl_enabled);
        $this->assertNull($language->toArray()['deletedAt']);
    }

    public function test_scopes(): void
    {
        AccessibilityPreference::factory()->highContrast()->create();
        AccessibilityPreference::factory()->reducedMotion()->create();
        AccessibilityPreference::factory()->create();

        $this->assertSame(1, AccessibilityPreference::withHighContrast()->count());
        $this->assertSame(1, AccessibilityPreference::withReducedMotion()->count());

        LanguagePreference::factory()->rtl()->create();
        LanguagePreference::factory()->language('fr')->create();

        $this->assertSame(1, LanguagePreference::rtl()->count());
        $this->assertSame(1, LanguagePreference::forLanguage('FR-fr')->count());
        $this->assertSame(LanguagePreference::SUPPORTED_LANGUAGES, LanguagePreference::supportedLanguages());
    }
}
