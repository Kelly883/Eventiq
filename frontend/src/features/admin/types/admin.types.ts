/**
 * Admin API contract — mirrors the Laravel admin resources exactly.
 * Ids: User/Payment/Payout/Setting/AuditLog are UUID strings;
 * Event/organizer ids are integers. Money amounts are decimal strings.
 * Unions below are kept in sync with PHP enums by scripts/check-enum-sync.ts.
 */

export type UserRole = 'admin' | 'organizer' | 'attendee';

export type UserStatus = 'active' | 'suspended' | 'pending';

export type EventStatus = 'published' | 'draft' | 'cancelled' | 'flagged' | 'pending_review';

/** Mirrors App\Features\Payment\Enums\PaymentStatus (success, not completed). */
export type PaymentStatus =
  | 'initiated'
  | 'pending'
  | 'processing'
  | 'success'
  | 'failed'
  | 'refunded'
  | 'partially_refunded'
  | 'expired'
  | 'reversed'
  | 'abandoned'
  | 'charged_back'
  | 'refund_pending'
  | 'refund_failed'
  | 'cancelled';

/** Mirrors App\Features\Payouts\Enums\PayoutStatus. */
export type PayoutStatus =
  | 'pending'
  | 'calculated'
  | 'approved'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type SettingCategory = 'platform' | 'fraud' | 'payments' | 'notifications' | 'system';

export type SettingValueType = 'string' | 'number' | 'boolean' | 'json';

/** Mirrors App\Features\Compliance\Enums\AuditLogTargetType. */
export type TargetType =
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

export type TrendDirection = 'up' | 'down' | 'flat';

export type AlertType = 'payment_failure' | 'fraud_spike' | 'system_error' | 'payout_failure' | 'low_inventory';

export type AlertSeverity = 'critical' | 'warning' | 'info';

export interface AdminUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: UserRole | string | null;
  readonly status: UserStatus | string;
  readonly registeredAt: string | null;
  readonly lastLoginAt: string | null;
  readonly emailVerified: boolean;
  readonly emailVerifiedAt: string | null;
  readonly twoFactorEnabled: boolean;
  readonly permissions: string[];
  readonly suspensionReason: string | null;
  readonly suspensionDate: string | null;
  readonly suspendedBy: string | null;
  readonly suspendedUntil: string | null;
}

export interface AdminEvent {
  readonly id: number;
  readonly title: string;
  readonly organizerId: number | null;
  readonly organizerName: string | null;
  readonly status: EventStatus | string;
  readonly category: string | null;
  readonly attendeeCount: number;
  readonly ticketsSold: number;
  /** Decimal string, e.g. "150000.00". */
  readonly revenue: string;
  readonly startDatetime: string | null;
  readonly endDatetime: string | null;
  readonly venueName: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly bannerImageUrl: string | null;
  readonly capacity: number | null;
  readonly description: string | null;
  readonly createdAt: string | null;
  readonly flagReason: string | null;
  readonly flagDate: string | null;
  readonly moderatedBy: string | null;
  readonly moderatedAt: string | null;
  readonly moderationReason: string | null;
}

export interface AdminPayment {
  readonly id: string;
  readonly orderId: string | null;
  /** Decimal string, e.g. "1500.50". */
  readonly amount: string;
  readonly currency: string;
  readonly paymentMethod: string | null;
  readonly gateway: string | null;
  readonly status: PaymentStatus;
  readonly gatewayResponseCode: string | null;
  readonly gatewayReference: string | null;
  readonly timestamp: string | null;
  readonly buyerEmail: string | null;
  readonly fraudDetectionMethod: string | null;
  readonly refundedAmount: string | null;
  readonly isFullyRefunded: boolean;
  readonly refundReason: string | null;
  readonly settledAt: string | null;
  readonly paidAt: string | null;
  readonly fees: string | null;
  readonly netAmount: string | null;
  readonly pendingRefundRequestId?: string | null;
  /** Latest pending refund REQUEST amount/currency/reason (may be partial). */
  readonly pendingRefundAmount?: string | null;
  readonly pendingRefundCurrency?: string | null;
  readonly pendingRefundReason?: string | null;
  /** Total pending refund requests for this payment (>1 = approving settles only the latest). */
  readonly pendingRefundCount?: number;
}

export interface AdminSettings {
  readonly id: string;
  readonly settingKey: string;
  readonly settingValue: string | number | boolean | Record<string, unknown> | unknown[] | null;
  readonly valueType: SettingValueType;
  readonly description: string | null;
  readonly category: SettingCategory;
  readonly isEditable: boolean;
  readonly lastModifiedBy: string | null;
  readonly lastModifiedByName: string | null;
  readonly lastModifiedAt: string | null;
}

/**
 * AuditLog represents an admin-facing audit trail entry.
 * `performedByName` is resolved server-side from the user relation.
 */
export interface AuditLog {
  readonly id: string;
  readonly userId: string | null;
  readonly action: string;
  readonly targetType: TargetType | string | null;
  readonly targetId: string | null;
  readonly targetName: string | null;
  readonly description: string | null;
  readonly status: string | null;
  readonly complianceClassification: string | null;
  readonly metadata: Record<string, unknown>;
  readonly changedFields: Record<string, unknown> | unknown[] | null;
  readonly ipAddress: string | null;
  readonly createdAt: string | null;
  readonly performedByName: string | null;
}

export interface RevenueByCurrency {
  readonly currency: string;
  /** Decimal strings; gross is successful-payment revenue for the period. */
  readonly gross: string;
  readonly refunds?: string;
  readonly net?: string;
  readonly orders?: number;
}

export interface DashboardMetrics {
  readonly period: string;
  /**
   * Decimal string summed across ALL currencies by the API — do not
   * present as a single-currency total; use revenueByCurrency.
   */
  readonly totalRevenue: string;
  readonly revenueByCurrency?: RevenueByCurrency[];
  readonly activeEvents: number;
  readonly pendingApprovals: number;
  readonly flaggedTransactions: number;
  readonly failedPayouts: number;
  readonly revenueTrend: TrendDirection;
  readonly eventsTrend: TrendDirection;
  readonly transactionsTrend: TrendDirection;
  /** Payment count in the period (the volume behind the trend). */
  readonly paymentVolume?: number;
}

export interface DashboardAlert {
  readonly id: string;
  readonly type: AlertType;
  readonly severity: AlertSeverity;
  readonly title: string;
  readonly description: string;
  readonly actionUrl: string;
  readonly timestamp: string | null;
  // Legacy fields kept by the API for backward compatibility.
  readonly message?: string;
  readonly source?: string;
  readonly createdAt?: string | null;
  readonly metadata?: Record<string, unknown>;
}

/** Mirrors App\Features\Payouts\Resources\PayoutResource. */
export interface AdminPayout {
  readonly id: string;
  readonly organizerId: number;
  readonly settlementPolicyId: string | null;
  readonly settlementPeriodStartDate: string | null;
  readonly settlementPeriodEndDate: string | null;
  readonly grossRevenue: number;
  readonly refundsDeducted: number;
  readonly netRevenue: number;
  readonly platformCommissionPercentage: number;
  readonly platformCommissionAmount: number;
  readonly processingFeePercentage: number;
  readonly processingFeeAmount: number;
  readonly taxWithholdingPercentage: number | null;
  readonly taxWithholdingAmount: number | null;
  readonly payoutAmount: number;
  readonly payoutAmountFormatted: string;
  readonly currency: string;
  readonly payoutMethod: string | null;
  readonly status: PayoutStatus;
  readonly statusLabel: string;
  readonly statusBadgeColor: string;
  readonly failureReason: string | null;
  readonly retryCount: number;
  readonly nextRetryAt: string | null;
  readonly canRetry: boolean;
  readonly approvedBy: string | null;
  readonly approvedAt: string | null;
  readonly processingStartedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly organizer?: {
    readonly id: number;
    readonly displayName: string | null;
    readonly email: string | null;
  } | null;
}

export interface AdminUserUpdate {
  readonly role?: UserRole;
  readonly status?: UserStatus;
  readonly suspensionReason?: string | null;
  readonly suspensionDate?: string | null;
  readonly suspendedUntil?: string | null;
}

export interface AdminUserSuspendRequest {
  readonly reason: string;
  readonly suspendedUntil?: string | null;
}

export interface AdminEventFlagRequest {
  readonly reason: string;
}

export interface AdminEventCancelRequest {
  readonly reason: string;
}

/**
 * No admin payment-refund endpoint exists yet: refunds run through the
 * ticket-level RefundService (request -> approve). Kept for the future
 * endpoint; do not call it against the API today.
 */
export interface PaymentRefundRequest {
  readonly amount: number;
  readonly reason: string;
}

export interface TicketPurgeResponse {
  readonly success: boolean;
  readonly message: string;
  readonly ticketId: string;
  readonly checkInsPreserved: number;
  // Legacy snake_case keys also present in the response.
  readonly ticket_id?: string;
  readonly check_ins_preserved?: number;
}

export interface ReconciliationStatusRow {
  readonly count: number;
  readonly gross: string;
  readonly net: string;
  readonly fees: string;
  readonly refunded: string;
}

export interface ReconciliationReport {
  /** Platform default currency; byStatus figures are in this currency only. */
  readonly currency?: string;
  readonly byStatus: Record<string, ReconciliationStatusRow>;
  /** Every currency present, keyed by currency then status — never sum across currencies. */
  readonly byCurrency?: Record<string, Record<string, ReconciliationStatusRow>>;
  /** Successful gross only (success/refunded/partially_refunded), keyed by currency. */
  readonly byMethod: Array<{
    paymentMethod: string | null;
    currency: string;
    count: number;
    gross: string;
    refunded: string;
  }>;
}

export interface ReconciliationChartPoint {
  readonly day: string;
  readonly status: PaymentStatus | string;
  readonly currency: string;
  readonly count: number;
  readonly gross: string;
  readonly refunded: string;
}
