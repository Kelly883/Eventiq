<?php

namespace App\Support;

/**
 * Real classification for audit rows, derived from the action.
 *
 * Previously every writer defaulted to 'internal', so the
 * classification column was decorative and restricted-visibility
 * gating hid nothing. Now sensitive actions are classified at
 * write time, and an explicit classification can only raise —
 * never lower — the derived level (fail closed).
 *
 * - restricted: privilege grants, admin creation, approvals,
 *   purge, audit export, role/permission mutation.
 * - confidential: PII access/search, settings, suspensions,
 *   money decisions (refund/payout approve), event moderation.
 * - internal: everything else.
 */
class AuditClassification
{
    private const RANK = [
        'public' => 0,
        'internal' => 1,
        'confidential' => 2,
        'restricted' => 3,
    ];

    private const RESTRICTED = [
        'role_assigned', 'admin_role_requested', 'admin_role_rejected',
        'permission_granted', 'permission_revoked', 'user_permission_changed',
        'admin_account_created', 'admin_approval_requested',
        'admin_approval_approved', 'admin_approval_rejected',
        'ticket.purged', 'compliance.audit_logs.export',
        'data_export_requested', 'role_created', 'role_updated',
        'role_deleted', 'role_permissions_updated',
        'permission_request_approved', 'permission_request_rejected',
        // Credential issuance: who minted/rotated a live API key.
        'api_key_created', 'api_key_rotated',
    ];

    private const CONFIDENTIAL = [
        'admin_setting_changed', 'admin_users_search', 'admin_users_viewed',
        'admin_user_viewed', 'admin_user_updated', 'user_suspended',
        'user_unsuspended', 'refund_approved', 'refund_rejected',
        'payout_approved', 'payout_rejected', 'event_flagged',
        'event_unflagged', 'event_cancelled', 'event_approved',
        'admin_tickets_viewed', 'admin_ticket_viewed',
        'compliance.audit_logs.viewed', 'compliance.audit_logs.bulk_tag',
        'fraud_approved', 'fraud_flagged', 'payout_list_viewed',
        // Credential lifecycle, data export and webhook-security
        // events: plain admins must not see these (key names/scopes,
        // export activity, webhook URLs).
        'api_key_revoked', 'check_in_export', 'webhook_auto_disabled',
    ];

    public static function forAction(string $action): string
    {
        if (in_array($action, self::RESTRICTED, true)) {
            return 'restricted';
        }
        if (in_array($action, self::CONFIDENTIAL, true)) {
            return 'confidential';
        }

        // Pattern floor for future writers: credential, export and
        // webhook-security actions are confidential even when the
        // exact action name is not listed above yet.
        $normalized = strtolower($action);
        if (str_starts_with($normalized, 'api_key_')
            || str_starts_with($normalized, 'webhook_')
            || str_ends_with($normalized, '_export')
            || str_contains($normalized, '.export')
            || str_contains($normalized, 'password')
            || str_contains($normalized, 'two_factor')
            || str_contains($normalized, '2fa')
            || str_contains($normalized, 'credential')) {
            return 'confidential';
        }

        return 'internal';
    }

    /** Highest of derived vs explicit; invalid explicit is ignored. */
    public static function resolve(string $action, ?string $explicit): string
    {
        $derived = self::forAction($action);
        if ($explicit === null || ! isset(self::RANK[$explicit])) {
            return $derived;
        }

        return self::RANK[$explicit] > self::RANK[$derived] ? $explicit : $derived;
    }

    /** @return string[] actions at or above the given level (for backfill) */
    public static function actionsAtLeast(string $level): array
    {
        return match ($level) {
            'restricted' => self::RESTRICTED,
            'confidential' => array_merge(self::RESTRICTED, self::CONFIDENTIAL),
            default => [],
        };
    }

    public static function restrictedActions(): array
    {
        return self::RESTRICTED;
    }

    public static function confidentialActions(): array
    {
        return self::CONFIDENTIAL;
    }
}
