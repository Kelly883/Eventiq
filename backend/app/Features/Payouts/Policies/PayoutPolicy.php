<?php

namespace App\Features\Payouts\Policies;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Models\User;

class PayoutPolicy
{
    private function isAdmin(User $user): bool
    {
        // Canonical: legacy role column + admin role + every
        // superadmin spelling (route role:admin uses the same check).
        return $user->isAdmin();
    }

    public function viewAny(User $user): bool
    {
        return $this->isAdmin($user) || $user->organizer !== null;
    }

    public function view(User $user, Payout $payout): bool
    {
        if ($this->isAdmin($user)) {
            return true;
        }
        $organizerId = $user->organizer?->id;
        return $organizerId !== null && (string) $payout->organizer_id === (string) $organizerId;
    }

    public function viewAnyAdmin(User $user): bool
    {
        return $this->isAdmin($user);
    }

    public function viewAdmin(User $user, Payout $payout): bool
    {
        return $this->isAdmin($user);
    }

    public function create(User $user): bool
    {
        return $this->isAdmin($user);
    }

    public function approve(User $user, Payout $payout): bool
    {
        if (! $this->isAdmin($user)) {
            return false;
        }
        // Maker-checker: creator/calculator cannot approve own work.
        // Null maker means system-generated (see Payout::makerId()).
        $maker = $payout->makerId();

        return $maker === null || $maker !== (string) $user->id;
    }

    public function process(User $user, Payout $payout): bool
    {
        return $this->isAdmin($user);
    }

    public function update(User $user, SettlementPolicy $policy): bool
    {
        return $this->isAdmin($user);
    }

    public function delete(User $user, Payout $payout): bool
    {
        return $this->isAdmin($user)
            && in_array($payout->status, [PayoutStatus::Pending, PayoutStatus::Calculated], true);
    }
}
