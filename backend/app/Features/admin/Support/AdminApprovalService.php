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
        // #67: dedupe ONLY an identical repeat by the same maker.
        // A different requester/payload/reason gets its own request,
        // so nobody approves planted parameters believing they are
        // the ones they asked for.
        $existing = AdminApprovalRequest::where('type', $type)
            ->where('target_type', $targetType)
            ->where('target_id', $targetId)
            ->where('requester_id', $requester->id)
            ->where('status', AdminApprovalRequest::STATUS_PENDING)
            ->where(function ($q) {
                $q->whereNull('expires_at')->orWhere('expires_at', '>', now());
            })
            ->get()
            ->first(fn ($row) => self::canonical($row->payload ?? []) === self::canonical($payload)
                && ($row->reason ?? null) === $reason);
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

        // Autocommit conditional claim for every type (audit #69
        // did this for event-cancel only; the remaining types
        // still ran DB::transaction + lockForUpdate, which aborts
        // SQLSTATE 25P02 on the Neon pooler). The checker decision
        // is claimed by ONE conditional UPDATE pending -> approved
        // before execution, so two checkers cannot both execute.
        // If execution fails, the claim is compensated back to
        // pending (conditional on our claim still being in place)
        // so the request can be reviewed again — except
        // event-cancel, whose execution is resumable/idempotent
        // per ticket and must stay approved once money may have
        // moved (see EventCancellationService).
        $approval = AdminApprovalRequest::whereKey($approval->id)->firstOrFail();
        if (! $approval->isPending()) {
            throw new \RuntimeException('Request already resolved', 409);
        }
        if ($approval->isExpired()) {
            $approval->forceFill(['status' => AdminApprovalRequest::STATUS_EXPIRED])->save();
            throw new \RuntimeException('Request has expired; submit it again', 409);
        }
        if ((string) $approval->requester_id === (string) $approver->id) {
            throw new \RuntimeException('Cannot approve your own request — a second admin must approve', 403);
        }
        if ($approval->requiresSuperAdminApprover() && ! $approver->isSuperAdmin()) {
            throw new \RuntimeException('Only a superadmin can approve this request', 403);
        }

        $resolvedAt = now();
        $claimed = DB::table('admin_approval_requests')
            ->where('id', $approval->id)
            ->where('status', AdminApprovalRequest::STATUS_PENDING)
            ->where(function ($q) use ($resolvedAt) {
                $q->whereNull('expires_at')->orWhere('expires_at', '>', $resolvedAt);
            })
            ->update([
                'status' => AdminApprovalRequest::STATUS_APPROVED,
                'approved_by' => $approver->id,
                'resolved_at' => $resolvedAt,
                'updated_at' => $resolvedAt,
            ]);
        if ($claimed !== 1) {
            throw new \RuntimeException('Request already resolved', 409);
        }
        $approval->refresh();

        try {
            $result = $this->execute($approval, $approver);
        } catch (\Throwable $e) {
            if ($approval->type !== AdminApprovalRequest::TYPE_EVENT_CANCEL) {
                \App\Support\AbortedConnectionGuard::clear('admin_approval.compensate', (string) $approver->id);
                DB::table('admin_approval_requests')
                    ->where('id', $approval->id)
                    ->where('status', AdminApprovalRequest::STATUS_APPROVED)
                    ->where('approved_by', $approver->id)
                    ->where('resolved_at', $resolvedAt)
                    ->update([
                        'status' => AdminApprovalRequest::STATUS_PENDING,
                        'approved_by' => null,
                        'resolved_at' => null,
                        'updated_at' => now(),
                    ]);
            }
            throw $e;
        }

        $this->auditLogService->log('admin_approval_approved', $approval->target_type ?? 'admin_approval', $approval->target_id, [
            'approval_id' => $approval->id,
            'type' => $approval->type,
            'requester_id' => $approval->requester_id,
            'result' => $result,
        ], $approver->id, classification: 'restricted');

        return ['approval' => $approval, 'result' => $result];
    }

    public function reject(AdminApprovalRequest $approval, User $approver, ?string $reason = null): AdminApprovalRequest
    {
        // Autocommit conditional claim (see approve()).
        $approval = AdminApprovalRequest::whereKey($approval->id)->firstOrFail();
        if (! $approval->isPending()) {
            throw new \RuntimeException('Request already resolved', 409);
        }
        if ((string) $approval->requester_id === (string) $approver->id) {
            throw new \RuntimeException('Cannot reject your own request — withdraw it by letting it expire or ask a second admin', 403);
        }
        if ($approval->requiresSuperAdminApprover() && ! $approver->isSuperAdmin()) {
            throw new \RuntimeException('Only a superadmin can reject this request', 403);
        }

        $resolvedAt = now();
        $claimed = DB::table('admin_approval_requests')
            ->where('id', $approval->id)
            ->where('status', AdminApprovalRequest::STATUS_PENDING)
            ->update([
                'status' => AdminApprovalRequest::STATUS_REJECTED,
                'approved_by' => $approver->id,
                'resolved_at' => $resolvedAt,
                'reason' => $reason ?? $approval->reason,
                'updated_at' => $resolvedAt,
            ]);
        if ($claimed !== 1) {
            throw new \RuntimeException('Request already resolved', 409);
        }
        $approval->refresh();

        $this->auditLogService->log('admin_approval_rejected', $approval->target_type ?? 'admin_approval', $approval->target_id, [
            'approval_id' => $approval->id,
            'type' => $approval->type,
            'requester_id' => $approval->requester_id,
        ], $approver->id, classification: 'restricted');

        return $approval;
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

        $role = Role::ensureByName('admin', 'Administrator');

        $user = User::unguarded(fn () => User::create([
            'name' => $payload['name'],
            'email' => $payload['email'],
            'passwordHash' => $payload['password_hash'],
            'role' => 'admin',
            'role_id' => $role->id,
            'emailVerified' => true,
            'email_verified_at' => now(),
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
        $ticket = Ticket::whereKey($approval->target_id)->first();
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

        // Conditional claim: only the run that flips a non-purged
        // ticket purges it; a racing purge affects 0 rows.
        $purged = Ticket::whereKey($ticket->id)
            ->where('status', '!=', 'purged')
            ->update([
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
            'updated_at' => now(),
            ]);
        if ($purged !== 1) {
            throw new \RuntimeException('Ticket already purged', 409);
        }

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
        $setting = AdminSettings::byKey($payload['key'])->first();
        if (! $setting) {
            throw new \RuntimeException('Setting not found', 404);
        }

        // #68: revalidate at execution — editable flag, old-value
        // compare-and-swap, and the endpoint's semantic rules. A
        // stale approval must not overwrite a newer deliberate value.
        if (! $setting->is_editable) {
            throw new \RuntimeException('This setting is not editable.', 422);
        }
        $oldValue = $setting->typedValue();
        if (array_key_exists('old_value', $payload)
            && self::canonical($oldValue) !== self::canonical($payload['old_value'])) {
            throw new \RuntimeException('Setting has changed since this request was made; submit it again.', 409);
        }
        $value = self::validateSettingValue($setting, $payload['value'] ?? null);
        // Compare-and-swap on the observed updated_at + editable
        // flag (autocommit; the old lockForUpdate died with its
        // statement): a concurrent deliberate change between the
        // old-value check and this write makes the claim affect
        // 0 rows instead of being silently overwritten.
        $claimed = AdminSettings::whereKey($setting->id)
            ->where('is_editable', true)
            ->where('updated_at', $setting->updated_at)
            ->update([
                'setting_value' => json_encode($value),
                'description' => $payload['description'] ?? $setting->description,
                'last_modified_by' => $approver->id,
                'last_modified_at' => now(),
                'updated_at' => now(),
            ]);
        if ($claimed !== 1) {
            throw new \RuntimeException('Setting has changed since this request was made; submit it again.', 409);
        }
        PlatformSettings::forget($setting->setting_key);

        $this->auditLogService->log('admin_setting_changed', 'setting', $setting->id, [
            'setting_key' => $setting->setting_key,
            'oldValue' => $oldValue,
            'newValue' => $value,
            'approval_id' => $approval->id,
            'requested_by' => $approval->requester_id,
        ], $approver->id, classification: 'restricted');

        return ['setting_key' => $setting->setting_key, 'value' => $value];
    }

    /** Canonical form for payload/old-value comparison (#67/#68). */
    private static function canonical(mixed $value): string
    {
        if (is_array($value)) {
            if (! array_is_list($value)) {
                ksort($value);
            }
            $value = array_map(fn ($v) => json_decode(self::canonical($v), true), $value);
        } elseif (is_numeric($value) && ! is_string($value)) {
            $value = $value + 0;
        }

        return (string) json_encode($value);
    }

    /** Mirror of AdminSettingController::validateValue semantics (#68). */
    private static function validateSettingValue(AdminSettings $setting, mixed $value): mixed
    {
        $fail = fn (string $m) => throw new \RuntimeException($m, 422);
        $type = $setting->value_type ?: 'json';
        $typed = match ($type) {
            'string' => is_string($value) ? $value : $fail('Value must be a string.'),
            'number' => is_numeric($value) ? $value + 0 : $fail('Value must be a number.'),
            'boolean' => is_bool($value) ? $value : $fail('Value must be a boolean.'),
            default => is_array($value) ? $value : $fail('Value must be a JSON object/array.'),
        };
        switch ($setting->setting_key) {
            case 'payments.platform_commission_percentage':
            case 'fraud.auto_block_threshold':
            case 'fraud.review_threshold':
                if ($typed < 0 || $typed > 100) {
                    $fail('Value must be between 0 and 100.');
                }
                if ($setting->setting_key !== 'payments.platform_commission_percentage') {
                    $review = $setting->setting_key === 'fraud.review_threshold'
                        ? $typed : PlatformSettings::number('fraud.review_threshold', 40);
                    $block = $setting->setting_key === 'fraud.auto_block_threshold'
                        ? $typed : PlatformSettings::number('fraud.auto_block_threshold', 70);
                    if ($review >= $block) {
                        $fail('Review threshold must be below the auto-block threshold.');
                    }
                }
                break;
            case 'payments.default_currency':
                if (! preg_match('/^[A-Z]{3}$/', (string) $typed)) {
                    $fail('Currency must be a 3-letter ISO code (e.g. NGN).');
                }
                break;
            case 'platform.support_email':
                if (! filter_var($typed, FILTER_VALIDATE_EMAIL)) {
                    $fail('Support email must be a valid email address.');
                }
                break;
            case 'platform.name':
                if (trim((string) $typed) === '' || strlen((string) $typed) > 100) {
                    $fail('Platform name must be 1-100 characters.');
                }
                break;
            case 'system.audit_retention_days':
                if ($typed < 30 || $typed > 36500) {
                    $fail('Audit retention must be between 30 and 36500 days.');
                }
                break;
            default:
                if ($type === 'string' && strlen((string) $typed) > 1000) {
                    $fail('Value must be at most 1000 characters.');
                }
                if (is_array($typed) && strlen((string) json_encode($typed)) > 10000) {
                    $fail('Value must be at most 10000 bytes when encoded.');
                }
                if ($type === 'number' && ! is_finite((float) $typed)) {
                    $fail('Value must be a finite number.');
                }
        }

        return $typed;
    }

    private function executeRoleDelete(AdminApprovalRequest $approval, User $approver): array
    {
        $role = Role::whereKey($approval->target_id)->first();
        if (! $role) {
            throw new \RuntimeException('Role not found', 404);
        }
        if ($role->isSystemRole || $role->isPrivileged()) {
            throw new \RuntimeException('System/privileged roles cannot be deleted', 403);
        }

        $userIds = $role->users()->pluck('users.id')->all();
        // Users whose primary role this is fall back to attendee
        // rather than keeping a dangling role string/role_id.
        $attendee = Role::ensureByName('attendee', 'Attendee');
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
        // Already cancelled = resume an interrupted execution;
        // cancel() is idempotent per ticket (#69).

        return app(EventCancellationService::class)->cancel(
            $event,
            (string) ($approval->payload['reason'] ?? $approval->reason ?? 'Cancelled by administrator'),
            $approver,
            approvalExecuted: true
        );
    }
}
