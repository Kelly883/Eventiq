export type ComplianceClassification = 'public' | 'internal' | 'confidential' | 'restricted';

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
  | 'inventory.adjust_window';

export type AuditLogTargetType = 'user' | 'event' | 'order' | 'payout' | 'refund' | 'refund_request' | 'payment' | 'setting' | 'ticket' | 'pricing_window' | 'email_template' | 'audit_log' | 'compliance_report_generation' | 'dashboard' | 'accessibility_preference' | 'language_preference' | 'organizer' | 'organizer_payout_method' | 'ticket_inventory';

export type AuditLogStatus = 'success' | 'failure' | 'warning' | 'pending';

export interface AuditLogGeolocation {
  readonly ip_address?: string;
  readonly [key: string]: unknown;
}

export interface AuditLogJsonData {
  readonly [key: string]: unknown;
}

export interface AuditLog {
  readonly id: string;
  readonly userId: string;
  readonly performedByName?: string | null;
  readonly action: AuditLogAction;
  readonly targetType: AuditLogTargetType;
  readonly targetId: string | null;
  readonly targetName?: string | null;
  readonly description: string | null;
  readonly source: string | null;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly geolocation: AuditLogGeolocation | null;
  readonly requestData: AuditLogJsonData | null;
  readonly responseData: AuditLogJsonData | null;
  readonly changedFields: AuditLogJsonData | null;
  readonly errorMessage: string | null;
  readonly errorCode: string | null;
  readonly status: AuditLogStatus;
  readonly complianceClassification: ComplianceClassification;
  readonly retentionDate: string | null;
  readonly retentionReason: string | null;
  readonly metadata: AuditLogJsonData;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt?: string;
}

export interface AuditLogFilter {
  readonly dateRange?: {
    readonly start: string;
    readonly end: string;
  };
  readonly action?: AuditLogAction;
  readonly targetType?: AuditLogTargetType;
  readonly status?: AuditLogStatus;
  readonly classification?: ComplianceClassification;
  readonly search?: string;
  readonly perPage?: number;
}

export interface AuditLogMetrics {
  readonly totalEvents: number;
  readonly successRate: number;
  readonly failedCount: number;
  readonly retentionDaysRemaining: number;
}

export interface AuditLogListResponse {
  readonly data: AuditLog[];
  readonly metrics: AuditLogMetrics;
}

export interface AuditLogPaginatedListResponse {
  readonly data: AuditLog[];
  readonly metrics: AuditLogMetrics;
  readonly total: number;
  readonly perPage: number;
  readonly currentPage: number;
  readonly lastPage: number;
}

export function isAuditLogAction(value: string): value is AuditLogAction {
  return [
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
    'admin.dashboard.overview',
    'admin.dashboard.activity_feed',
    'admin.dashboard.alerts',
    'update',
  ].includes(value);
}

export function isAuditLogTargetType(value: string): value is AuditLogTargetType {
  return ['user', 'event', 'order', 'payout', 'refund', 'refund_request', 'payment', 'setting', 'ticket', 'pricing_window', 'email_template', 'audit_log', 'compliance_report_generation', 'dashboard', 'accessibility_preference', 'language_preference'].includes(value);
}

export function isAuditLogStatus(value: string): value is AuditLogStatus {
  return ['success', 'failure', 'warning', 'pending'].includes(value);
}

export function isComplianceClassification(value: string): value is ComplianceClassification {
  return ['public', 'internal', 'confidential', 'restricted'].includes(value);
}

export function normalizeAuditLog(raw: Partial<AuditLog> & { id: string }): AuditLog {
  const action = isAuditLogAction(raw.action ?? '') ? raw.action! : 'user_login';
  const targetType = isAuditLogTargetType(raw.targetType ?? '') ? raw.targetType! : 'user';
  const status = isAuditLogStatus(raw.status ?? '') ? raw.status! : 'success';
  const complianceClassification = isComplianceClassification(raw.complianceClassification ?? '')
    ? raw.complianceClassification!
    : 'internal';

  return {
    id: raw.id,
    userId: raw.userId ?? '',
    performedByName: raw.performedByName ?? null,
    action,
    targetType,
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
    status,
    complianceClassification,
    retentionDate: raw.retentionDate ?? null,
    retentionReason: raw.retentionReason ?? null,
    metadata: raw.metadata ?? {},
    createdAt: raw.createdAt ?? new Date().toISOString(),
    updatedAt: raw.updatedAt ?? new Date().toISOString(),
    deletedAt: raw.deletedAt,
  };
}

export interface AuditLogDetailsResponse {
  readonly data: AuditLog;
}
