<?php

namespace App\Features\admin\Support;

use App\Features\admin\Models\AdminSettings;
use App\Features\Checkout\Models\Ticket;
use App\Features\CheckIn\Models\CheckIn;
use App\Features\Compliance\Services\AuditLogService;
use App\Models\AdminApprovalRequest;
use App\Models\Event;
use App\Models\Role;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Maker-checker execution for destructive admin actions.
 *
 * request() records a pending approval (deduped per type+target);
 * approve() enforces: checker is an admin, checker != maker,
 * superadmin checker where required, not expired — then executes
 * the action exactly as recorded and audits both steps at
 * restricted classification.
 */
class AdminApprovalService
{
    public function __construct(private AuditLogService $auditLogService)
    {
    }

    public function request(
        string $type,
        User $requester,
        ?string $targetType,
        ?string $targetId,
        array $payload,
        ?string $reason = null,
    ): AdminApprovalRequest {
        $existing = AdminApprovalRequest::where('type', $type)
            ->where('target_type', $targetType)
            ->where('target_id', $targetId)
            ->where('status', AdminApprovalRequest::STATUS_PENDING)
            ->where(function ($q) {
                $q->whereNull('expires_at')->orWhere('expires_at', '>', now());
            })
            ->first();
        if ($existing) {
            return $existing;
        }

        $approval = AdminApprovalRequest::create([
            'type' => $type,
            'requester_id' => $requester->id,
            'target_type' => $targetType,
            'target_id' => $targetId,
            'payload' => $payload,
            'reason' => $reason,
            'status' => AdminApprovalRequest::STATUS_PENDING,
            'expires_at' => now()->addDays(7),
        ]);

        $this->auditLogService->log('admin_approval_requested', $targetType ?? 'admin_approval', $targetId, [
            'approval_id' => $approval->id,
            'type' => $type,
            'reason' => $reason,
        ], $requester->id, classification: 'restricted');

        return $approval;
    }

    /**
     * @return array{approval: AdminApprovalRequest, result: array}
     *
     * @throws \RuntimeException with an HTTP-ish code on any guard failure
     */
    public function approve(AdminApprovalRequest $approval, User $approver): array
    {
        // Expire outside the transaction so the status update is
        // not rolled back by the guard exception.
        if ($approval->isPending() && $approval->isExpired()) {
            $approval->forceFill(['status' => AdminApprovalRequest::STATUS_EXPIRED])->save();
            throw new \RuntimeException('Request has expired; submit it again', 409);
        }

        return DB::transaction(function () use ($approval, $approver) {
            $approval = AdminApprovalRequest::whereKey($approval->id)->lockForUpdate()->firstOrFail();

            if (! $approval->isPending()) {
                throw new \RuntimeException('Request already resolved', 409);
            }
            if ($approval->isExpired()) {
                throw new \RuntimeException('Request has expired; submit it again', 409);
            }
            if ((string) $approval->requester_id === (string) $approver->id) {
                throw new \RuntimeException('Cannot approve your own request — a second admin must approve', 403);
            }
            if ($approval->requiresSuperAdminApprover() && ! $approver->isSuperAdmin()) {
                throw new \RuntimeException('Only a superadmin can approve this request', 403);
            }

            $result = $this->execute($approval, $approver);

            $approval->forceFill([
                'status' => AdminApprovalRequest::STATUS_APPROVED,
                'approved_by' => $approver->id,
                'resolved_at' => now(),
            ])->save();

            $this->auditLogService->log('admin_approval_approved', $approval->target_type ?? 'admin_approval', $approval->target_id, [
                'approval_id' => $approval->id,
                'type' => $approval->type,
                'requester_id' => $approval->requester_id,
                'result' => $result,
            ], $approver->id, classification: 'restricted');

            return ['approval' => $approval, 'result' => $result];
        });
    }

    public function reject(AdminApprovalRequest $approval, User $approver, ?string $reason = null): AdminApprovalRequest
    {
        return DB::transaction(function () use ($approval, $approver, $reason) {
            $approval = AdminApprovalRequest::whereKey($approval->id)->lockForUpdate()->firstOrFail();
            if (! $approval->isPending()) {
                throw new \RuntimeException('Request already resolved', 409);
            }
            if ((string) $approval->requester_id === (string) $approver->id) {
                throw new \RuntimeException('Cannot reject your own request — withdraw it by letting it expire or ask a second admin', 403);
            }

            $approval->forceFill([
                'status' => AdminApprovalRequest::STATUS_REJECTED,
                'approved_by' => $approver->id,
                'resolved_at' => now(),
                'reason' => $reason ?? $approval->reason,
            ])->save();

            $this->auditLogService->log('admin_approval_rejected', $approval->target_type ?? 'admin_approval', $approval->target_id, [
                'approval_id' => $approval->id,
                'type' => $approval->type,
                'requester_id' => $approval->requester_id,
            ], $approver->id, classification: 'restricted');

            return $approval;
        });
    }

    private function execute(AdminApprovalRequest $approval, User $approver): array
    {
        return match ($approval->type) {
            AdminApprovalRequest::TYPE_ADMIN_ACCOUNT_CREATE => $this->executeAdminAccountCreate($approval),
            AdminApprovalRequest::TYPE_TICKET_PURGE => $this->executeTicketPurge($approval, $approver),
            AdminApprovalRequest::TYPE_SETTING_CHANGE => $this->executeSettingChange($approval, $approver),
            AdminApprovalRequest::TYPE_ROLE_DELETE => $this->executeRoleDelete($approval, $approver),
            AdminApprovalRequest::TYPE_EVENT_CANCEL => $this->executeEventCancel($approval, $approver),
            default => throw new \RuntimeException('Unknown approval type', 422),
        };
    }

    private function executeAdminAccountCreate(AdminApprovalRequest $approval): array
    {
        $payload = $approval->payload ?? [];
        if (User::where('email', $payload['email'] ?? '')->exists()) {
            throw new \RuntimeException('A user with this email already exists', 409);
        }

        $role = Role::firstOrCreate(
            ['name' => 'admin'],
            ['description' => 'Administrator', 'isSystemRole' => true]
        );

        $user = User::unguarded(fn () => User::create([
            'name' => $payload['name'],
            'email' => $payload['email'],
            'passwordHash' => $payload['password_hash'],
            'role' => 'admin',
            'role_id' => $role->id,
            'emailVerified' => true,
            'status' => 'active',
            // Creator chose the password: force rotation on first use.
            'must_change_password' => true,
        ]));
        $user->roles()->sync([$role->id]);

        $this->auditLogService->log('admin_account_created', 'user', $user->id, [
            'email' => $user->email,
            'role' => 'admin',
            'approval_id' => $approval->id,
            'must_change_password' => true,
        ], $approval->requester_id, classification: 'restricted');

        return ['user_id' => $user->id, 'email' => $user->email];
    }

    private function executeTicketPurge(AdminApprovalRequest $approval, User $approver): array
    {
        $ticket = Ticket::whereKey($approval->target_id)->lockForUpdate()->first();
        if (! $ticket) {
            throw new \RuntimeException('Ticket not found', 404);
        }
        if ($ticket->status === 'purged') {
            throw new \RuntimeException('Ticket already purged', 409);
        }

        // Anonymized audit: identifiers and counts only — the purge
        // must not copy the PII it destroys into the audit trail.
        $attendeeHash = $ticket->attendee_email
            ? substr(hash('sha256', strtolower(trim($ticket->attendee_email))), 0, 16)
            : null;
        $checkInCount = Schema::hasTable('check_ins')
            ? CheckIn::where('ticket_id', $ticket->id)->count()
            : 0;

        $ticket->forceFill([
            'attendee_name' => null,
            'attendee_email' => null,
            'qr_code_data' => null,
            'qr_code_secret' => null,
            'status' => 'purged',
            'checked_in' => false,
            'checked_in_at' => null,
            'checked_in_by' => null,
            'qr_code_generated_at' => null,
            'qr_code_expires_at' => null,
            'qr_code_scanned_count' => 0,
            'last_qr_scan_at' => null,
            'first_scanned_at' => null,
        ])->save();

        $this->auditLogService->log('ticket.purged', 'ticket', $ticket->id, [
            'ticket_id' => $ticket->ticket_id,
            'event_id' => $ticket->event_id,
            'reason' => $approval->payload['reason'] ?? $approval->reason,
            'attendee_email_hash' => $attendeeHash,
            'check_in_records_preserved' => $checkInCount,
            'approval_id' => $approval->id,
            'requested_by' => $approval->requester_id,
        ], $approver->id, classification: 'restricted');

        return ['ticket_id' => $ticket->ticket_id, 'check_ins_preserved' => $checkInCount];
    }

    private function executeSettingChange(AdminApprovalRequest $approval, User $approver): array
    {
        $payload = $approval->payload ?? [];
        $setting = AdminSettings::byKey($payload['key'])->lockForUpdate()->first();
        if (! $setting) {
            throw new \RuntimeException('Setting not found', 404);
        }

        $oldValue = $setting->typedValue();
        $setting->forceFill([
            'setting_value' => $payload['value'],
            'description' => $payload['description'] ?? $setting->description,
            'last_modified_by' => $approver->id,
            'last_modified_at' => now(),
        ])->save();
        PlatformSettings::forget($setting->setting_key);

        $this->auditLogService->log('admin_setting_changed', 'setting', $setting->id, [
            'setting_key' => $setting->setting_key,
            'oldValue' => $oldValue,
            'newValue' => $payload['value'],
            'approval_id' => $approval->id,
            'requested_by' => $approval->requester_id,
        ], $approver->id, classification: 'restricted');

        return ['setting_key' => $setting->setting_key, 'value' => $payload['value']];
    }

    private function executeRoleDelete(AdminApprovalRequest $approval, User $approver): array
    {
        $role = Role::whereKey($approval->target_id)->lockForUpdate()->first();
        if (! $role) {
            throw new \RuntimeException('Role not found', 404);
        }
        if ($role->isSystemRole || $role->isPrivileged()) {
            throw new \RuntimeException('System/privileged roles cannot be deleted', 403);
        }

        $userIds = $role->users()->pluck('users.id')->all();
        // Users whose primary role this is fall back to attendee
        // rather than keeping a dangling role string/role_id.
        $attendee = Role::firstOrCreate(
            ['name' => 'attendee'],
            ['description' => 'Attendee', 'isSystemRole' => true]
        );
        User::where('role_id', $role->id)->update([
            'role_id' => $attendee->id,
            'role' => 'attendee',
        ]);
        $role->users()->detach();
        $role->permissions()->detach();
        $roleName = $role->name;
        $role->delete();

        foreach (User::whereIn('id', $userIds)->get() as $user) {
            $user->revokeAllCredentials();
        }

        $this->auditLogService->log('role_deleted', 'role', $approval->target_id, [
            'role_name' => $roleName,
            'affected_users' => count($userIds),
            'approval_id' => $approval->id,
            'requested_by' => $approval->requester_id,
        ], $approver->id, classification: 'restricted');

        return ['role_name' => $roleName, 'affected_users' => count($userIds)];
    }

    private function executeEventCancel(AdminApprovalRequest $approval, User $approver): array
    {
        $event = Event::find($approval->target_id);
        if (! $event) {
            throw new \RuntimeException('Event not found', 404);
        }
        if ($event->status === 'cancelled') {
            throw new \RuntimeException('Event is already cancelled', 409);
        }

        return app(EventCancellationService::class)->cancel(
            $event,
            (string) ($approval->payload['reason'] ?? $approval->reason ?? 'Cancelled by administrator'),
            $approver
        );
    }
}
