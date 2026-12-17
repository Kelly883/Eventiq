<?php
namespace App\Features\ApiKeys\Enums;
enum WebhookStatus: string {
    case Active='active'; case Inactive='inactive'; case Failed='failed'; case Disabled='disabled';
    public static function values(): array { return array_column(self::cases(),'value'); }
}
