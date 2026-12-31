<?php

namespace App\Models\Concerns;

use App\Features\Compliance\Enums\AuditLogAction;
use App\Features\Compliance\Enums\AuditLogTargetType;
use App\Features\Compliance\Models\AuditLogTag;
use App\Models\User;
use App\Support\AuditClassification;
use App\Support\AuditSanitizer;
use App\Support\AuditTargetNameResolver;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Facades\Schema;

/**
 * Shared hardening for every model over the audit_logs table
 * (App\Models\AuditLog, Compliance AuditLog, and subclasses).
 *
 * - Write-time redaction + JSON caps (AuditSanitizer): stored payloads
 *   never contain secrets; redaction is irreversible.
 * - target_name snapshot at write time (no N+1, survives deletion).
 * - Append-only guard on update (DB triggers enforce it too).
 * - One unified scope set: filter keys, date semantics, search,
 *   classification visibility, tags.
 */
trait HardenedAuditLog
{
    protected static function bootHardenedAuditLog(): void
    {
        static::creating(function ($model) {
            // Classification floor at write time for EVERY writer:
            // direct AuditLog::create callers stamped credential /
            // export / webhook actions 'internal', which plain admins
            // can read. An explicit value may only raise the derived
            // level, never lower it.
            $actionValue = $model->action instanceof \BackedEnum
                ? $model->action->value
                : (string) ($model->action ?? '');
            $explicit = $model->compliance_classification instanceof \BackedEnum
                ? $model->compliance_classification->value
                : $model->compliance_classification;
            $model->compliance_classification = AuditClassification::resolve(
                $actionValue,
                is_string($explicit) ? $explicit : null
            );

            foreach (['geolocation', 'request_data', 'response_data', 'changed_fields', 'metadata'] as $field) {
                if (isset($model->{$field})) {
                    $model->{$field} = AuditSanitizer::sanitizeJsonField($model->{$field});
                }
            }

            // user_agent is varchar(500); a long UA must truncate, not
            // fail the audit insert on Postgres (22001).
            if (! empty($model->user_agent) && is_string($model->user_agent)) {
                $model->user_agent = mb_substr($model->user_agent, 0, 500);
            }

            foreach (['description', 'error_message'] as $field) {
                if (! empty($model->{$field}) && is_string($model->{$field})) {
                    $model->{$field} = AuditSanitizer::sanitizeString($model->{$field});
                }
            }

            if (empty($model->target_name) && self::auditHasTargetNameColumn()) {
                $type = $model->target_type instanceof \BackedEnum
                    ? $model->target_type->value
                    : $model->target_type;
                try {
                    $model->target_name = AuditTargetNameResolver::resolve(
                        $type !== null ? (string) $type : null,
                        $model->target_id
                    );
                } catch (\Throwable) {
                    // Name snapshot is best-effort: never let it fail
                    // (or mask the real error behind) the audit insert.
                    $model->target_name = null;
                }
            }
        });

        static::updating(function ($model) {
            $dirty = $model->getDirty();
            unset($dirty['updated_at'], $dirty['deleted_at']);
            if (! empty($dirty)) {
                throw new \RuntimeException('audit_logs is immutable and cannot be updated.');
            }
        });
    }

    private static function auditHasTargetNameColumn(): bool
    {
        // Not cached: hand-built schemas (tests, partial deploys) can
        // differ within one process, and a stale "true" would make
        // every audit insert fail on a missing column.
        //
        // Never throw: this probe runs inside the caller's
        // transaction, and on Postgres/Neon-pooler an already-aborted
        // transaction makes the introspection query itself fail with
        // SQLSTATE[25P02], masking the original error behind a
        // schema-probe stack trace (seen in Render logs 2026-12-31).
        // Returning false just skips the target_name snapshot; the
        // insert then surfaces the real error if there is one.
        try {
            return Schema::hasColumn('audit_logs', 'target_name');
        } catch (\Throwable) {
            return false;
        }
    }

    public function tags(): HasMany
    {
        return $this->hasMany(AuditLogTag::class, 'audit_log_id');
    }

    /** Sanitized copy of the record; never mutates the model. */
    public function maskSensitiveData(): array
    {
        return AuditSanitizer::sanitizeRecord($this->toArray());
    }

    /**
     * Snapshot name if present, else the raw target id. Read paths that
     * render lists call AuditTargetNameResolver::fillMissing() first so
     * legacy rows resolve grouped-by-type instead of per-row here.
     */
    public function getTargetName(): ?string
    {
        if (! empty($this->target_name)) {
            return (string) $this->target_name;
        }

        return $this->target_id !== null && $this->target_id !== ''
            ? (string) $this->target_id
            : null;
    }

    /**
     * Classification gating: superadmins see everything; regular admins
     * see public/internal only. Unknown/legacy classifications fail
     * closed (hidden from regular admins).
     */
    public function scopeVisibleTo($query, ?User $viewer)
    {
        // Superadmins and explicit audit.view_restricted holders
        // see confidential/restricted rows. The permission alone
        // grants no admin access — only this visibility.
        if ($viewer !== null && $viewer->canViewRestrictedAudit()) {
            return $query;
        }

        return $query->whereIn('compliance_classification', ['public', 'internal']);
    }

    public function scopeByAction($query, string $action)
    {
        $canonical = AuditLogAction::normalize($action)?->value ?? $action;

        return $query->where('action', $canonical);
    }

    public function scopeByTargetType($query, string $targetType)
    {
        $canonical = AuditLogTargetType::normalize($targetType)?->value ?? $targetType;

        return $query->where('target_type', $canonical);
    }

    public function scopeByTargetId($query, string $targetId)
    {
        return $query->where('target_id', $targetId);
    }

    public function scopeByTarget($query, string $targetType, string $targetId)
    {
        return $query->byTargetType($targetType)->where('target_id', $targetId);
    }

    public function scopeByStatus($query, string $status)
    {
        return $query->where('status', $status);
    }

    public function scopeByClassification($query, string $classification)
    {
        return $query->where('compliance_classification', $classification);
    }

    public function scopeByUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopeByAdmin($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopeForUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopeByTag($query, string $tag)
    {
        return $query->whereHas('tags', fn ($q) => $q->where('tag', $tag));
    }

    /**
     * Inclusive date range. Bare dates (Y-m-d) span the whole day;
     * datetimes are used as given.
     */
    public function scopeForDateRange($query, $start, $end)
    {
        return $query->whereBetween('created_at', [
            self::auditRangeBound($start, true),
            self::auditRangeBound($end, false),
        ]);
    }

    private static function auditRangeBound($value, bool $isStart): string
    {
        if ($value instanceof \DateTimeInterface) {
            return Carbon::instance(\DateTime::createFromInterface($value))->toDateTimeString();
        }

        $value = (string) $value;
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $value)) {
            return $isStart ? $value.' 00:00:00' : $value.' 23:59:59';
        }

        return Carbon::parse($value)->toDateTimeString();
    }

    /** Last $days, newest first, future-dated rows excluded. */
    public function scopeRecent($query, int $days = 7)
    {
        return $query->whereBetween('created_at', [now()->subDays($days), now()])
            ->orderByDesc('created_at');
    }

    public function scopeSearch($query, string $term)
    {
        $like = \App\Support\LikeSearch::pattern($term);

        return $query->where(function ($q) use ($like) {
            $q->whereRaw(\App\Support\LikeSearch::clause('description'), [$like])
                ->orWhereRaw(\App\Support\LikeSearch::clause('action'), [$like])
                ->when(self::auditHasTargetNameColumn(), fn ($w) => $w->orWhereRaw(\App\Support\LikeSearch::clause('target_name'), [$like]))
                ->orWhereRaw(\App\Support\LikeSearch::clause('target_id'), [$like])
                ->orWhereHas('user', fn ($u) => $u->whereRaw(\App\Support\LikeSearch::clause('name'), [$like])
                    ->orWhereRaw(\App\Support\LikeSearch::clause('email'), [$like]));
        });
    }

    /**
     * Unified filter scope. Accepts camelCase and snake_case keys and
     * both date-key styles (from/to, start_date/end_date, date_from/
     * date_to). The legacy $perPage argument no longer triggers a
     * discarded paginate() call — callers paginate explicitly.
     */
    public function scopeFilter($query, array $filters = [], ?int $perPage = null)
    {
        $get = fn (array $keys) => collect($keys)
            ->map(fn ($k) => $filters[$k] ?? null)
            ->first(fn ($v) => $v !== null && $v !== '');

        if ($action = $get(['action'])) {
            $query->byAction($action);
        }
        if ($targetType = $get(['target_type', 'targetType'])) {
            $query->byTargetType($targetType);
        }
        if ($targetId = $get(['target_id', 'targetId'])) {
            $query->byTargetId((string) $targetId);
        }
        if ($userId = $get(['user_id', 'userId'])) {
            $query->byUser((string) $userId);
        }
        if ($status = $get(['status'])) {
            $query->byStatus($status);
        }
        if ($classification = $get(['classification', 'compliance_classification'])) {
            $query->byClassification($classification);
        }
        foreach ([
            'actions' => 'action', 'targetTypes' => 'target_type',
            'statuses' => 'status', 'classifications' => 'compliance_classification',
        ] as $key => $column) {
            $values = $filters[$key] ?? null;
            if (is_array($values) && $values !== []) {
                $query->whereIn($column, $values);
            }
        }
        if ($tag = $get(['tag'])) {
            $query->byTag($tag);
        }
        if ($search = $get(['search', 'query'])) {
            $query->search($search);
        }

        $from = $get(['from', 'start_date', 'date_from', 'start']);
        $to = $get(['to', 'end_date', 'date_to', 'end']);
        if ($from && $to) {
            $query->forDateRange($from, $to);
        } elseif ($from) {
            $query->where('created_at', '>=', self::auditRangeBound($from, true));
        } elseif ($to) {
            $query->where('created_at', '<=', self::auditRangeBound($to, false));
        }

        return $query;
    }

    public function scopeLatest($query)
    {
        return $query->orderByDesc('created_at');
    }

    public function scopeOldest($query)
    {
        return $query->orderBy('created_at');
    }
}
