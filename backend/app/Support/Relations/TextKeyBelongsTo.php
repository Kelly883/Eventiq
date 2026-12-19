<?php

namespace App\Support\Relations;

use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * BelongsTo where the foreign key is a free-form text column
 * (e.g. audit_logs.target_id) that usually holds the related model's
 * UUID but may hold legacy/non-UUID values. Comparing such a value
 * directly against a Postgres uuid column raises 22P02; casting the
 * owner key to text makes a non-matching value simply miss, on both
 * Postgres and SQLite, for lazy and eager loading alike.
 */
class TextKeyBelongsTo extends BelongsTo
{
    public function addConstraints()
    {
        if (static::$constraints) {
            $key = $this->getQualifiedOwnerKeyName();

            $this->query->whereRaw(
                "CAST({$key} AS TEXT) = ?",
                [(string) $this->getForeignKeyFrom($this->child)]
            );
        }
    }

    public function addEagerConstraints(array $models)
    {
        $key = $this->getQualifiedOwnerKeyName();
        $values = array_values(array_unique(array_map(
            fn ($value) => (string) $value,
            $this->getEagerModelKeys($models)
        )));

        if ($values === []) {
            $this->query->whereRaw('1 = 0');

            return;
        }

        $placeholders = implode(',', array_fill(0, count($values), '?'));
        $this->query->whereRaw("CAST({$key} AS TEXT) IN ({$placeholders})", $values);
    }
}
