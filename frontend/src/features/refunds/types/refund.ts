import type { AppealStatus, RefundMethod, RefundReason, RefundStatus } from './enums';

/**
 * Mirrors App\Features\Refunds\Resources\RefundRequestResource exactly:
 * amounts are decimal strings, nullable fields are JSON null (not
 * undefined), eventId is numeric (events PK is bigint), all other ids
 * are strings. `appeals`/`ticket` are only present when eager-loaded.
 */
export interface RefundAppeal {
  readonly id: string;
  readonly refundRequestId: string;
  readonly userId: string | null;
  readonly appealReason: string;
  readonly status: AppealStatus;
  readonly reviewedBy: string | null;
  readonly reviewNotes: string | null;
  readonly reviewedAt: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface RefundPolicySnapshot {
  readonly refund_policy_id: string;
  readonly refund_window_days: number | null;
  readonly refund_percentage_before_event: string | null;
  readonly refund_percentage_after_event_start: string | null;
  readonly allow_refunds_after_event_start: boolean;
  readonly processing_time_business_days: number | null;
  readonly allowed_refund_methods: RefundMethod[] | null;
  readonly refund_reasons: RefundReason[] | null;
  readonly max_refunds_per_user: number | null;
  readonly captured_at: string;
  readonly backfilled?: boolean;
}

export interface RefundRequest {
  readonly refundRequestId: string;
  readonly ticketId: string | null;
  readonly orderId: string | null;
  readonly userId: string | null;
  readonly guestEmail: string | null;
  readonly eventId: number | null;
  readonly refundPolicyId: string | null;
  readonly paymentId: string | null;
  readonly status: RefundStatus;
  readonly statusLabel: string;
  readonly originalAmount: string;
  readonly refundAmount: string;
  readonly requestedAmount: string | null;
  readonly approvedAmount: string | null;
  readonly refundPercentage: string;
  readonly currency: string;
  readonly formattedAmount: string;
  readonly formattedRefundAmount: string;
  readonly refundMethod: RefundMethod;
  readonly reason: RefundReason;
  readonly explanation: string | null;
  readonly expectedProcessingDays: number | null;
  readonly referenceNumber: string | null;
  readonly adminNotes: string | null;
  readonly rejectionReason: string | null;
  readonly approvedBy: string | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: string | null;
  readonly approvedAt: string | null;
  readonly processingStartedAt: string | null;
  readonly completedAt: string | null;
  readonly paymentGatewayRefundId: string | null;
  readonly appealCount: number;
  readonly lastAppealAt: string | null;
  readonly isEligibleForAppeal: boolean;
  readonly appealDeadline: string | null;
  readonly policySnapshot: RefundPolicySnapshot | null;
  readonly appeals?: RefundAppeal[];
  readonly ticket?: {
    readonly id: string;
    readonly status: string | null;
    readonly event: { readonly id: number; readonly title: string } | null;
  } | null;
  readonly user?: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
  } | null;
  readonly event?: {
    readonly id: number;
    readonly title: string;
    readonly startDatetime: string | null;
  } | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

/** Mirrors App\Features\Refunds\Resources\RefundPolicyResource. */
export interface RefundPolicy {
  readonly id: string;
  readonly eventId: number | null;
  readonly organizerId: number | null;
  readonly description: string | null;
  readonly refundWindowDays: number | null;
  readonly refundPercentageBeforeEvent: string;
  readonly refundPercentageAfterEventStart: string | null;
  readonly allowRefundsAfterEventStart: boolean;
  readonly processingTimeBusinessDays: number | null;
  readonly allowedRefundMethods: RefundMethod[] | null;
  readonly requiresApproval: boolean;
  readonly autoApproveThreshold: string | null;
  readonly maxRefundsPerUser: number | null;
  readonly refundReasons: RefundReason[] | null;
  readonly cancellationPolicy: string | null;
  readonly isActive: boolean;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}
