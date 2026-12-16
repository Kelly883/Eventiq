<?php

namespace App\Observers;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Services\AdminDashboardCacheService;

class PayoutObserver
{
    public function created(Payout $payout): void
    {
        if ($payout->status === PayoutStatus::Failed) {
            AdminDashboardCacheService::invalidateAlerts();
        }
        AdminDashboardCacheService::invalidateOverview();
    }

    public function updated(Payout $payout): void
    {
        if ($payout->status === PayoutStatus::Failed) {
            AdminDashboardCacheService::invalidateAlerts();
        }
        AdminDashboardCacheService::invalidateOverview();
    }
}
