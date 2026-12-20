/**
 * Compliance audit-log types. Mirrors the PHP enums + AuditLogResource.
 * check-enum-sync verifies the unions AND the const arrays below
 * against the PHP enums, so guards/FilterPanel cannot go stale.
 *
 * Unknown/legacy enum values pass through normalizeAuditLog verbatim
 * (typed as union | string) — the UI must never falsify the trail by
 * rewriting an unrecognized action to a known one.
 */

export type ComplianceClassification =
  | 'public'
  | 'internal'
  | 'confidential'
  | 'restricted';

export type AuditLogAction =
  | 'user_login'
  | 'user_logout'
  | 'user_suspended'
  | 'event_created'
  | 'event_approved'
  | 'event_flagged'
  | 'event_cancelled'
  | 'payment_processed'
  | 'payment_refunded'
  | 'refund.requested'
  | 'refund_approved'
  | 'refund_rejected'
  | 'payout_approved'
  | 'payout_rejected'
  | 'ticket_checked_in'
  | 'ticket_voided'
  | 'ticket.purged'
  | 'fraud_flagged'
  | 'fraud_approved'
  | 'admin_setting_changed'
  | 'admin_account_created'
  | 'user_permission_changed'
  | 'data_export_requested'
  | 'analytics.viewed'
  | 'payout_list_viewed'
  | 'accessibility_preferences_updated'
  | 'language_preferences_updated'
  | 'check_in'
  | 'pricing_window.created'
  | 'pricing_window.updated'
  | 'pricing_window.deleted'
  | 'pricing_window.restored'
  | 'ticket_tier.created'
  | 'ticket_tier.updated'
  | 'ticket_tier.deleted'
  | 'email_template.created'
  | 'email_template.updated'
  | 'email_template.deleted'
  | 'compliance.audit_logs.export'
  | 'compliance.audit_logs.bulk_tag'
  | 'compliance_report.queued'
  | 'compliance_report.downloaded'
  | 'admin.dashboard.overview'
  | 'admin.dashboard.activity_feed'
  | 'admin.dashboard.alerts'
  | 'update'
  | 'user_unsuspended'
  | 'event_unflagged'
  | 'event.updated'
  | 'event.deleted'
  | 'event.restored'
  | 'event.viewed'
  | 'event.show_attempt'
  | 'event.show_not_found'
  | 'event.show_unauthorized'
  | 'event.create_failed'
  | 'event.delete_failed'
  | 'event.banner_uploaded'
  | 'event.banner_upload_not_found'
  | 'event.banner_upload_unauthorized'
  | 'refund.appealed'
  | 'refund.retry_requested'
  | 'refund.completed'
  | 'refund.failed'
  | 'admin.dashboard.viewed'
  | 'admin_users_search'
  | 'admin_user_updated'
  | 'role_assigned'
  | 'admin_role_requested'
  | 'admin_role_rejected'
  | 'permission_granted'
  | 'permission_revoked'
  | 'profile_updated'
  | 'avatar_uploaded'
  | 'payout_method.created'
  | 'payout_method.deleted'
  | 'compliance.audit_logs.viewed'
  | 'inventory.adjust'
  | 'inventory.adjust_window'
  | 'admin_approval_requested'
  | 'admin_approval_approved'
  | 'admin_approval_rejected'
  | 'role_created'
  | 'role_updated'
  | 'role_deleted'
  | 'role_permissions_updated'
  | 'permission_request_approved'
  | 'permission_request_rejected'
  | 'admin_users_viewed'
  | 'admin_user_viewed'
  | 'admin_tickets_viewed'
  | 'admin_ticket_viewed';

export type AuditLogTargetType =
  | 'user'
  | 'event'
  | 'order'
  | 'payout'
  | 'refund'
  | 'refund_request'
  | 'payment'
  | 'setting'
  | 'ticket'
  | 'pricing_window'
  | 'email_template'
  | 'audit_log'
  | 'compliance_report_generation'
  | 'dashboard'
  | 'accessibility_preference'
  | 'language_preference'
  | 'organizer'
  | 'organizer_payout_method'
  | 'ticket_inventory'
  | 'role'
  | 'admin_approval';

export type AuditLogStatus =
  | 'success'
  | 'failure'
  | 'warning'
  | 'pending';

export const AUDIT_LOG_ACTIONS: readonly AuditLogAction[] = [
  'user_login',
  'user_logout',
  'user_suspended',
  'event_created',
  'event_approved',
  'event_flagged',
  'event_cancelled',
  'payment_processed',
  'payment_refunded',
  'refund.requested',
  'refund_approved',
  'refund_rejected',
  'payout_approved',
  'payout_rejected',
  'ticket_checked_in',
  'ticket_voided',
  'ticket.purged',
  'fraud_flagged',
  'fraud_approved',
  'admin_setting_changed',
  'admin_account_created',
  'user_permission_changed',
  'data_export_requested',
  'analytics.viewed',
  'payout_list_viewed',
  'accessibility_preferences_updated',
  'language_preferences_updated',
  'check_in',
  'pricing_window.created',
  'pricing_window.updated',
  'pricing_window.deleted',
  'pricing_window.restored',
  'ticket_tier.created',
  'ticket_tier.updated',
  'ticket_tier.deleted',
  'email_template.created',
  'email_template.updated',
  'email_template.deleted',
  'compliance.audit_logs.export',
  'compliance.audit_logs.bulk_tag',
  'compliance_report.queued',
  'compliance_report.downloaded',
  'admin.dashboard.overview',
  'admin.dashboard.activity_feed',
  'admin.dashboard.alerts',
  'update',
  'user_unsuspended',
  'event_unflagged',
  'event.updated',
  'event.deleted',
  'event.restored',
  'event.viewed',
  'event.show_attempt',
  'event.show_not_found',
  'event.show_unauthorized',
  'event.create_failed',
  'event.delete_failed',
  'event.banner_uploaded',
  'event.banner_upload_not_found',
  'event.banner_upload_unauthorized',
  'refund.appealed',
  'refund.retry_requested',
  'refund.completed',
  'refund.failed',
  'admin.dashboard.viewed',
  'admin_users_search',
  'admin_user_updated',
  'role_assigned',
  'admin_role_requested',
  'admin_role_rejected',
  'permission_granted',
  'permission_revoked',
  'profile_updated',
  'avatar_uploaded',
  'payout_method.created',
  'payout_method.deleted',
  'compliance.audit_logs.viewed',
  'inventory.adjust',
  'inventory.adjust_window',
  'admin_approval_requested',
  'admin_approval_approved',
  'admin_approval_rejected',
  'role_created',
  'role_updated',
  'role_deleted',
  'role_permissions_updated',
  'permission_request_approved',
  'permission_request_rejected',
  'admin_users_viewed',
  'admin_user_viewed',
  'admin_tickets_viewed',
  'admin_ticket_viewed',
];

export const AUDIT_LOG_TARGET_TYPES: readonly AuditLogTargetType[] = [
  'user',
  'event',
  'order',
  'payout',
  'refund',
  'refund_request',
  'payment',
  'setting',
  'ticket',
  'pricing_window',
  'email_template',
  'audit_log',
  'compliance_report_generation',
  'dashboard',
  'accessibility_preference',
  'language_preference',
  'organizer',
  'organizer_payout_method',
  'ticket_inventory',
  'role',
  'admin_approval',
];

export const AUDIT_LOG_STATUSES: readonly AuditLogStatus[] = [
  'success',
  'failure',
  'warning',
  'pending',
];

export const COMPLIANCE_CLASSIFICATIONS: readonly ComplianceClassification[] = [
  'public',
  'internal',
  'confidential',
  'restricted',
];

export interface AuditLogGeolocation {
  readonly ip_address?: string;
  readonly [key: string]: unknown;
}

export interface AuditLogJsonData {
  readonly [key: string]: unknown;
}

export interface AuditLog {
  readonly id: string;
  readonly userId: string | null;
  readonly performedByName?: string | null;
  readonly performedByEmail?: string | null;
  /** Known action or verbatim legacy/unknown value. */
  readonly action: AuditLogAction | string;
  readonly targetType: AuditLogTargetType | string;
  readonly targetId: string | null;
  readonly targetName?: string | null;
  readonly description: string | null;
  readonly source: string | null;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly geolocation: AuditLogGeolocation | null;
  /** Detail endpoint only; null in list responses. */
  readonly requestData: AuditLogJsonData | null;
  readonly responseData: AuditLogJsonData | null;
  readonly changedFields: AuditLogJsonData | unknown[] | null;
  readonly errorMessage: string | null;
  readonly errorCode: string | null;
  readonly status: AuditLogStatus | string;
  readonly complianceClassification: ComplianceClassification | string;
  readonly retentionDate: string | null;
  readonly retentionReason: string | null;
  readonly metadata: AuditLogJsonData;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

/** Query params accepted by GET /admin/compliance/audit-logs. */
export interface AuditLogFilter {
  readonly action?: AuditLogAction | string;
  readonly targetType?: AuditLogTargetType | string;
  readonly targetId?: string;
  readonly userId?: string;
  readonly status?: AuditLogStatus | string;
  readonly classification?: ComplianceClassification | string;
  readonly search?: string;
  readonly tag?: string;
  /** Bare date (YYYY-MM-DD, whole day) or datetime. */
  readonly from?: string;
  readonly to?: string;
  readonly sortBy?: 'createdAt' | 'action' | 'status';
  readonly sortOrder?: 'asc' | 'desc';
  readonly perPage?: number;
  readonly page?: number;
}

export interface AuditLogMetrics {
  readonly totalEvents: number;
  readonly successRate: number;
  readonly failedCount: number;
  readonly retentionDaysRemaining: number;
}

/** Actual API envelope: { data, summary, meta }. */
export interface AuditLogListResponse {
  readonly data: AuditLog[];
  readonly summary: AuditLogMetrics;
  readonly meta: {
    readonly total: number;
    readonly page: number;
    readonly perPage: number;
  };
}

export interface AuditLogDetailsResponse {
  readonly data: AuditLog;
}

export function isAuditLogAction(value: string): value is AuditLogAction {
  return (AUDIT_LOG_ACTIONS as readonly string[]).includes(value);
}

export function isAuditLogTargetType(value: string): value is AuditLogTargetType {
  return (AUDIT_LOG_TARGET_TYPES as readonly string[]).includes(value);
}

export function isAuditLogStatus(value: string): value is AuditLogStatus {
  return (AUDIT_LOG_STATUSES as readonly string[]).includes(value);
}

export function isComplianceClassification(
  value: string,
): value is ComplianceClassification {
  return (COMPLIANCE_CLASSIFICATIONS as readonly string[]).includes(value);
}

/**
 * Fill defaults for missing fields WITHOUT rewriting unknown enum
 * values: an unrecognized action/target/status/classification is
 * preserved verbatim so the UI shows what actually happened.
 */
export function normalizeAuditLog(raw: Partial<AuditLog> & { id: string }): AuditLog {
  return {
    id: raw.id,
    userId: raw.userId ?? null,
    performedByName: raw.performedByName ?? null,
    performedByEmail: raw.performedByEmail ?? null,
    action: raw.action ?? '',
    targetType: raw.targetType ?? '',
    targetId: raw.targetId ?? null,
    targetName: raw.targetName ?? null,
    description: raw.description ?? null,
    source: raw.source ?? null,
    ipAddress: raw.ipAddress ?? null,
    userAgent: raw.userAgent ?? null,
    geolocation: raw.geolocation ?? null,
    requestData: raw.requestData ?? null,
    responseData: raw.responseData ?? null,
    changedFields: raw.changedFields ?? null,
    errorMessage: raw.errorMessage ?? null,
    errorCode: raw.errorCode ?? null,
    status: raw.status ?? '',
    complianceClassification: raw.complianceClassification ?? '',
    retentionDate: raw.retentionDate ?? null,
    retentionReason: raw.retentionReason ?? null,
    metadata: raw.metadata ?? {},
    createdAt: raw.createdAt ?? '',
    updatedAt: raw.updatedAt ?? '',
    deletedAt: raw.deletedAt ?? null,
  };
}
