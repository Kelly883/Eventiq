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

    /** The payout pays this admin's own organizer account. */
    private function isOwnPayout(User $user, Payout $payout): bool
    {
        $organizer = $payout->organizer;
        $ownerId = $organizer?->user_id ?? $organizer?->userId ?? null;

        return $ownerId !== null && (string) $ownerId === (string) $user->id;
    }

    public function approve(User $user, Payout $payout): bool
    {
        if (! $this->isAdmin($user)) {
            return false;
        }
        // Self-dealing first: even a system-generated settlement
        // (null maker) for the admin's own organizer needs another
        // admin — maker-checker alone let that through.
        if ($this->isOwnPayout($user, $payout)) {
            return false;
        }
        // Maker-checker: creator/calculator cannot approve own work.
        // Null maker means system-generated (see Payout::makerId()).
        $maker = $payout->makerId();

        return $maker === null || $maker !== (string) $user->id;
    }

    public function process(User $user, Payout $payout): bool
    {
        return $this->isAdmin($user) && ! $this->isOwnPayout($user, $payout);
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
