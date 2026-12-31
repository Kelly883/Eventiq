<?php

namespace App\Features\admin\Resources;

use App\Models\User;
use Illuminate\Http\Resources\Json\JsonResource;

/** Matches TS AdminUser. Never exposes 2FA secrets/recovery codes. */
class AdminUserResource extends JsonResource
{
    public function toArray($request): array
    {
        /** @var User $user */
        $user = $this->resource;

        $role = $user->role;
        if (empty($role) && $user->relationLoaded('roleRelation') && $user->roleRelation) {
            $role = $user->roleRelation->name;
        }
        if (empty($role) && $user->relationLoaded('roles') && $user->roles->isNotEmpty()) {
            $role = $user->roles->first()->name;
        }

        return [
            'id' => (string) $user->id,
            'email' => $user->email,
            'name' => $user->name,
            'role' => $role,
            'status' => $user->status ?? 'active',
            'registeredAt' => $user->created_at?->toIso8601String(),
            'lastLoginAt' => $user->lastLoginAt?->toIso8601String(),
            'emailVerified' => (bool) ($user->emailVerified || $user->email_verified_at),
            'emailVerifiedAt' => $user->email_verified_at?->toIso8601String(),
            'twoFactorEnabled' => $user->hasTwoFactorEnabled(),
            // getRelation(): the legacy `permissions` column shadows the relation.
            'permissions' => $user->relationLoaded('permissions')
                ? $user->getRelation('permissions')->pluck('name')->values()->all()
                : [],
            'suspensionReason' => $user->suspension_reason,
            'suspensionDate' => $user->suspension_date?->toIso8601String(),
            'suspendedBy' => $user->suspended_by ? (string) $user->suspended_by : null,
            'suspendedUntil' => $user->suspended_until?->toIso8601String(),
        ];
    }
}
