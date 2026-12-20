<?php

namespace App\Models\Concerns;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;

/**
 * Shared behaviour for one-row-per-user preference models
 * (AccessibilityPreference, LanguagePreference).
 *
 * The using model must define:
 *  - public const DEFAULTS (snake_case attribute => default value)
 *  - protected static function preferenceRules(): array
 *  - optionally protected function prepareForValidation(): void
 *    (normalisation / derived fields, run before validation)
 */
trait UserPreference
{
    protected static function bootUserPreference(): void
    {
        static::saving(function ($model) {
            // A preference belongs to its user for life: user_id may be set
            // at creation but never reassigned afterwards (mass assignment
            // included), otherwise one user's settings could be moved onto
            // another account.
            if ($model->exists && $model->isDirty('user_id')) {
                throw ValidationException::withMessages([
                    'user_id' => ['Preferences cannot be reassigned to another user.'],
                ]);
            }

            $model->prepareForValidation();

            // Validate the RAW attributes, not attributesToArray(): casts /
            // accessors would otherwise launder invalid input before the
            // rules see it (e.g. high_contrast='banana' casting to true,
            // line_height=true casting to 1.0).
            $validator = Validator::make($model->getAttributes(), static::preferenceRules());
            if ($validator->fails()) {
                throw ValidationException::withMessages($validator->errors()->toArray());
            }
        });

        static::creating(function ($model) {
            // Friendly error instead of a raw unique-constraint exception
            // when a row (including a soft-deleted one, which the unique
            // index still spans) already exists for this user.
            if ($model->user_id !== null && $model->user_id !== ''
                && static::withTrashed()->where('user_id', $model->user_id)->exists()) {
                throw ValidationException::withMessages([
                    'user_id' => ['Preferences already exist for this user; use getOrCreateForUser().'],
                ]);
            }
        });
    }

    protected function prepareForValidation(): void
    {
    }

    /**
     * Public validation rules (PRD step 106) so controllers/requests
     * reuse the model's single source of truth instead of copying
     * ranges/enums that can drift.
     */
    public static function validationRules(): array
    {
        return static::preferenceRules();
    }

    /**
     * Return the user's preferences, creating them with DEFAULTS when none
     * exist. A soft-deleted row is restored with its previous values kept
     * (not reset to defaults), so deleting preferences never permanently
     * breaks the user's settings endpoint. Race-safe: if a concurrent
     * request inserts first, the unique violation is caught and the
     * winner's row is returned.
     */
    public static function getOrCreateForUser(?string $userId): static
    {
        if ($userId === null || trim($userId) === '') {
            throw ValidationException::withMessages([
                'user_id' => ['A user id is required.'],
            ]);
        }

        $existing = static::withTrashed()->where('user_id', $userId)->first();
        if ($existing !== null) {
            if ($existing->trashed()) {
                // Quietly: legacy rows may hold values that predate current
                // validation; restoring must not fail because of them. The
                // next update validates normally.
                $existing->restoreQuietly();
            }

            return $existing;
        }

        try {
            return static::create(array_merge(['user_id' => $userId], static::DEFAULTS));
        } catch (UniqueConstraintViolationException|ValidationException $e) {
            // A concurrent request won the insert race (unique violation),
            // or committed just before our creating-guard check ran
            // (duplicate ValidationException). Either way, return its row.
            // A ValidationException with no row present is a real
            // validation failure (e.g. unknown user) and is rethrown.
            $winner = static::withTrashed()->where('user_id', $userId)->first();
            if ($winner === null) {
                throw $e;
            }
            if ($winner->trashed()) {
                $winner->restoreQuietly();
            }

            return $winner;
        }
    }

    /** Reset every preference field to DEFAULTS (user_id untouched) and save. */
    public function resetToDefaults(): static
    {
        $this->fill(static::DEFAULTS);
        $this->save();

        return $this;
    }

    public function scopeForUser(Builder $query, string $userId): Builder
    {
        return $query->where('user_id', $userId);
    }
}
