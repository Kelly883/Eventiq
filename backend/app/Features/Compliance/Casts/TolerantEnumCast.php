<?php

namespace App\Features\Compliance\Casts;

use BackedEnum;
use Illuminate\Contracts\Database\Eloquent\CastsAttributes;
use Illuminate\Database\Eloquent\Model;

/**
 * Enum cast that never makes a row unreadable/unwritable: known values
 * become enum instances, unknown values round-trip as plain strings.
 *
 * Audit actions/targets are emitted by many callers; a strict enum cast
 * previously caused writes with unregistered actions to throw and be
 * silently dropped. Writers should still register new actions in the
 * enum (AuditLogService logs loudly when one is unregistered), but the
 * trail itself must never be lost or poison reads.
 */
class TolerantEnumCast implements CastsAttributes
{
    /** @param class-string<BackedEnum> $enumClass */
    public function __construct(private string $enumClass)
    {
    }

    public function get(Model $model, string $key, mixed $value, array $attributes): BackedEnum|string|null
    {
        if ($value === null) {
            return null;
        }

        return $this->enumClass::tryFrom((string) $value) ?? (string) $value;
    }

    public function serialize(Model $model, string $key, mixed $value, array $attributes): mixed
    {
        return $value instanceof BackedEnum ? $value->value : $value;
    }

    public function set(Model $model, string $key, mixed $value, array $attributes): array
    {
        if ($value instanceof BackedEnum) {
            $value = $value->value;
        }

        return [$key => $value];
    }
}
