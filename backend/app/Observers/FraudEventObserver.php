<?php

namespace App\Observers;

use App\Features\Fraud\Models\FraudEvent;
use App\Services\AdminDashboardCacheService;

class FraudEventObserver
{
    public function created(FraudEvent $fraudEvent): void
    {
        if ($fraudEvent->isBlocking() || in_array($fraudEvent->getOriginal('status'), FraudEvent::BLOCKING_STATUSES, true)) {
            AdminDashboardCacheService::invalidateAlerts();
        }
    }

    public function updated(FraudEvent $fraudEvent): void
    {
        if ($fraudEvent->isBlocking() || in_array($fraudEvent->getOriginal('status'), FraudEvent::BLOCKING_STATUSES, true)) {
            AdminDashboardCacheService::invalidateAlerts();
        }
    }
}
