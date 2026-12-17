<?php
namespace App\Features\ApiKeys\Enums;
enum DeliveryStatus: string {
    case Pending='pending'; case Success='success'; case Failed='failed'; case Error='error';
    public static function values(): array { return array_column(self::cases(),'value'); }
}
