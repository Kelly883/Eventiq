<?php

namespace App\Features\admin\Enums;

enum SettingCategory: string
{
    case Platform = 'platform';
    case Fraud = 'fraud';
    case Payments = 'payments';
    case Notifications = 'notifications';
    case System = 'system';
}
