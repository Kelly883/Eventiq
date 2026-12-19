<?php

namespace App\Support;

use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Resolves human-readable audit target names.
 *
 * New rows snapshot the name into audit_logs.target_name at write time
 * (survives target deletion, zero read queries). Legacy rows without a
 * snapshot are resolved in ONE query per distinct target type present
 * in the page — never one query per row.
 */
final class AuditTargetNameResolver
{
    /** target_type => [table, name column, id kind] */
    private const MAP = [
        'user' => ['users', 'name', 'uuid'],
        'event' => ['events', 'title', 'bigint'],
        'order' => ['orders', 'id', 'uuid'],
        'payment' => ['payments', 'gateway_reference', 'uuid'],
        'payout' => ['payouts', 'id', 'uuid'],
        'refund' => ['refund_requests', 'reference_number', 'uuid'],
        'refund_request' => ['refund_requests', 'reference_number', 'uuid'],
        'ticket' => ['tickets', 'ticket_id', 'uuid'],
        'setting' => ['admin_settings', 'setting_key', 'uuid'],
        'organizer' => ['organizers', 'displayName', 'bigint'],
    ];

    public static function resolve(?string $targetType, mixed $targetId): ?string
    {
        if ($targetType === null || $targetId === null || $targetId === '') {
            return null;
        }

        $names = self::resolveMany([[$targetType, $targetId]]);

        return $names[self::key($targetType, $targetId)] ?? null;
    }

    /**
     * @param  iterable<array{0:?string,1:mixed}>  $pairs
     * @return array<string, ?string> keyed by "type|id"
     */
    public static function resolveMany(iterable $pairs): array
    {
        $byType = [];
        foreach ($pairs as [$type, $id]) {
            if ($type === null || $id === null || $id === '' || ! isset(self::MAP[$type])) {
                continue;
            }
            $byType[$type][(string) $id] = true;
        }

        $out = [];
        foreach ($byType as $type => $ids) {
            [$table, $column, $kind] = self::MAP[$type];
            // Never cast-compare junk on Postgres: a caught
            // invalid-uuid error still poisons the surrounding
            // transaction (25P02). Filter ids to the column kind.
            $validIds = array_values(array_filter(
                array_keys($ids),
                fn ($id) => $kind === 'uuid'
                    ? \Illuminate\Support\Str::isUuid($id)
                    : ctype_digit($id)
            ));
            if ($validIds === []) {
                continue;
            }
            try {
                $rows = DB::table($table)
                    ->whereIn('id', $validIds)
                    ->pluck($column, 'id');
            } catch (\Throwable) {
                continue; // table/column absent on this schema
            }
            foreach ($rows as $id => $name) {
                $out[self::key($type, $id)] = $name !== null ? (string) $name : null;
            }
        }

        return $out;
    }

    /**
     * Fill missing target_name attributes on a page of audit models
     * in-memory (legacy rows), grouped by type. Models are not saved
     * (audit rows are immutable).
     */
    public static function fillMissing(Collection $logs): void
    {
        $pairs = [];
        foreach ($logs as $log) {
            if (empty($log->target_name)) {
                $type = $log->target_type instanceof \BackedEnum
                    ? $log->target_type->value
                    : $log->target_type;
                $pairs[] = [$type, $log->target_id];
            }
        }
        if ($pairs === []) {
            return;
        }

        $names = self::resolveMany($pairs);
        foreach ($logs as $log) {
            if (empty($log->target_name)) {
                $type = $log->target_type instanceof \BackedEnum
                    ? $log->target_type->value
                    : $log->target_type;
                $name = $names[self::key((string) $type, $log->target_id)] ?? null;
                if ($name !== null) {
                    $log->setAttribute('target_name', $name);
                }
            }
        }
    }

    private static function key(string $type, mixed $id): string
    {
        return $type.'|'.(string) $id;
    }
}
