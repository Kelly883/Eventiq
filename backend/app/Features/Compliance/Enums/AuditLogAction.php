<?php

namespace App\Features\Compliance\Enums;

enum AuditLogAction: string
{
    case USER_LOGIN = 'user_login';
    case USER_LOGOUT = 'user_logout';
    case USER_SUSPENDED = 'user_suspended';
    case EVENT_CREATED = 'event_created';
    case EVENT_APPROVED = 'event_approved';
    case EVENT_FLAGGED = 'event_flagged';
    case EVENT_CANCELLED = 'event_cancelled';
    case PAYMENT_PROCESSED = 'payment_processed';
    case PAYMENT_REFUNDED = 'payment_refunded';
    case REFUND_REQUESTED = 'refund.requested';
    case REFUND_APPROVED = 'refund_approved';
    case REFUND_REJECTED = 'refund_rejected';
    case PAYOUT_APPROVED = 'payout_approved';
    case PAYOUT_REJECTED = 'payout_rejected';
    case TICKET_CHECKED_IN = 'ticket_checked_in';
    case TICKET_VOIDED = 'ticket_voided';
    case TICKET_PURGED = 'ticket.purged';
    case FRAUD_FLAGGED = 'fraud_flagged';
    case FRAUD_APPROVED = 'fraud_approved';
    case ADMIN_SETTING_CHANGED = 'admin_setting_changed';
    case ADMIN_ACCOUNT_CREATED = 'admin_account_created';
    case USER_PERMISSION_CHANGED = 'user_permission_changed';
    case DATA_EXPORT_REQUESTED = 'data_export_requested';
    case CHECK_IN = 'check_in';
    case PRICING_WINDOW_CREATED = 'pricing_window.created';
    case PRICING_WINDOW_UPDATED = 'pricing_window.updated';
        case PRICING_WINDOW_DELETED = 'pricing_window.deleted';
    case PRICING_WINDOW_RESTORED = 'pricing_window.restored';
    case TICKET_TIER_CREATED = 'ticket_tier.created';
    case TICKET_TIER_UPDATED = 'ticket_tier.updated';
    case TICKET_TIER_DELETED = 'ticket_tier.deleted';
    case EMAIL_TEMPLATE_CREATED = 'email_template.created';
    case EMAIL_TEMPLATE_UPDATED = 'email_template.updated';
    case EMAIL_TEMPLATE_DELETED = 'email_template.deleted';
    case COMPLIANCE_AUDIT_LOG_EXPORT = 'compliance.audit_logs.export';
    case COMPLIANCE_AUDIT_LOG_BULK_TAG = 'compliance.audit_logs.bulk_tag';
    case COMPLIANCE_REPORT_QUEUED = 'compliance_report.queued';
    case COMPLIANCE_REPORT_DOWNLOADED = 'compliance_report.downloaded';
    case ADMIN_DASHBOARD_OVERVIEW = 'admin.dashboard.overview';
    case ADMIN_DASHBOARD_ACTIVITY_FEED = 'admin.dashboard.activity_feed';
    case ADMIN_DASHBOARD_ALERTS = 'admin.dashboard.alerts';
    case UPDATE = 'update';
    // Actions actually emitted by callers across app/ (previously rejected
    // by the enum cast and silently dropped by AuditLogService).
    case USER_UNSUSPENDED = 'user_unsuspended';
    case EVENT_UNFLAGGED = 'event_unflagged';
    case EVENT_UPDATED = 'event.updated';
    case EVENT_DELETED = 'event.deleted';
    case EVENT_RESTORED = 'event.restored';
    case EVENT_VIEWED = 'event.viewed';
    case EVENT_SHOW_ATTEMPT = 'event.show_attempt';
    case EVENT_SHOW_NOT_FOUND = 'event.show_not_found';
    case EVENT_SHOW_UNAUTHORIZED = 'event.show_unauthorized';
    case EVENT_CREATE_FAILED = 'event.create_failed';
    case EVENT_DELETE_FAILED = 'event.delete_failed';
    case EVENT_BANNER_UPLOADED = 'event.banner_uploaded';
    case EVENT_BANNER_UPLOAD_NOT_FOUND = 'event.banner_upload_not_found';
    case EVENT_BANNER_UPLOAD_UNAUTHORIZED = 'event.banner_upload_unauthorized';
    case REFUND_APPEALED = 'refund.appealed';
    case REFUND_RETRY_REQUESTED = 'refund.retry_requested';
    case REFUND_COMPLETED = 'refund.completed';
    case REFUND_FAILED = 'refund.failed';
    case ADMIN_DASHBOARD_VIEWED = 'admin.dashboard.viewed';
    case ADMIN_USERS_SEARCH = 'admin_users_search';
    case ADMIN_USER_UPDATED = 'admin_user_updated';
    case ROLE_ASSIGNED = 'role_assigned';
    case ADMIN_ROLE_REQUESTED = 'admin_role_requested';
    case ADMIN_ROLE_REJECTED = 'admin_role_rejected';
    case PERMISSION_GRANTED = 'permission_granted';
    case PERMISSION_REVOKED = 'permission_revoked';
    case PROFILE_UPDATED = 'profile_updated';
    case AVATAR_UPLOADED = 'avatar_uploaded';
    case PAYOUT_METHOD_CREATED = 'payout_method.created';
    case PAYOUT_METHOD_DELETED = 'payout_method.deleted';
    case COMPLIANCE_AUDIT_LOG_VIEWED = 'compliance.audit_logs.viewed';
    case INVENTORY_ADJUST = 'inventory.adjust';
    case INVENTORY_ADJUST_WINDOW = 'inventory.adjust_window';
    case ADMIN_APPROVAL_REQUESTED = 'admin_approval_requested';
    case ADMIN_APPROVAL_APPROVED = 'admin_approval_approved';
    case ADMIN_APPROVAL_REJECTED = 'admin_approval_rejected';
    case ROLE_CREATED = 'role_created';
    case ROLE_UPDATED = 'role_updated';
    case ROLE_DELETED = 'role_deleted';
    case ROLE_PERMISSIONS_UPDATED = 'role_permissions_updated';
    case PERMISSION_REQUEST_APPROVED = 'permission_request_approved';
    case PERMISSION_REQUEST_REJECTED = 'permission_request_rejected';
    case ADMIN_USERS_VIEWED = 'admin_users_viewed';
    case ADMIN_USER_VIEWED = 'admin_user_viewed';
    case ADMIN_TICKETS_VIEWED = 'admin_tickets_viewed';
    case ADMIN_TICKET_VIEWED = 'admin_ticket_viewed';
    case PAYOUT_LIST_VIEWED = 'payout_list_viewed';
    case ACCESSIBILITY_PREFERENCES_UPDATED = 'accessibility_preferences_updated';
    case LANGUAGE_PREFERENCES_UPDATED = 'language_preferences_updated';
    case ANALYTICS_VIEWED = 'analytics.viewed'; // PRD 282 analytics access trail

    /**
     * Canonicalize legacy/dot-name aliases to the stored enum value so
     * historical queries (byAction('refund_approved') etc.) keep working
     * regardless of which spelling a caller used.
     */
    public static function normalize(string $action): ?self
    {
        $aliases = [
            'refund.approved' => self::REFUND_APPROVED,
            'refund.rejected' => self::REFUND_REJECTED,
            'event.created' => self::EVENT_CREATED,
            'event.flagged' => self::EVENT_FLAGGED,
            'event.cancelled' => self::EVENT_CANCELLED,
            'user.suspended' => self::USER_SUSPENDED,
            'user.unsuspended' => self::USER_UNSUSPENDED,
            'setting.changed' => self::ADMIN_SETTING_CHANGED,
            'admin.setting.changed' => self::ADMIN_SETTING_CHANGED,
        ];

        return $aliases[$action] ?? self::tryFrom($action);
    }
}
