<?php

namespace App\Support;

/**
 * LIKE pattern escaping with ESCAPE '!'.
 *
 * ESCAPE '\' breaks PDO-pgsql placeholder parsing (the backslash
 * escapes the following quote for the driver), which turned admin
 * searches into Postgres 500s while SQLite tests stayed green.
 * '!' has no such interaction on either engine.
 */
class LikeSearch
{
    public static function pattern(string $term): string
    {
        return '%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $term).'%';
    }

    /** Raw clause fragment: `column LIKE ? ESCAPE '!'` (bind pattern()). */
    public static function clause(string $column): string
    {
        return "{$column} LIKE ? ESCAPE '!'";
    }
}
