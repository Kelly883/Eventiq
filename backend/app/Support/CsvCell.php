<?php

namespace App\Support;

/**
 * CSV cell encoding with spreadsheet formula-injection guard.
 *
 * A cell whose first non-space character is one of = + - @ (or a
 * tab/CR, which some parsers strip before evaluating) is prefixed
 * with a single quote so Excel/Sheets render it as text instead of
 * executing it as a formula. Quoting follows RFC 4180.
 */
class CsvCell
{
    public static function encode(mixed $value): string
    {
        $string = $value instanceof \BackedEnum ? (string) $value->value : (string) ($value ?? '');

        if ($string !== '' && preg_match('/^[\s]*[=+\-@\t\r]/', $string) === 1) {
            $string = "'".$string;
        }

        if (str_contains($string, ',') || str_contains($string, '"') || str_contains($string, "\n") || str_contains($string, "\r")) {
            return '"'.str_replace('"', '""', $string).'"';
        }

        return $string;
    }

    /** @param array<int,mixed> $row */
    public static function line(array $row): string
    {
        return implode(',', array_map(fn ($v) => self::encode($v), $row));
    }
}
