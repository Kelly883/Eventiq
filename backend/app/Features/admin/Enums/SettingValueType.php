<?php

namespace App\Features\admin\Enums;

/**
 * How an AdminSettings value is validated/coerced on write.
 * Stored values are JSON-encoded in the setting_value text column.
 */
enum SettingValueType: string
{
    case String = 'string';
    case Number = 'number';
    case Boolean = 'boolean';
    case Json = 'json';
}
