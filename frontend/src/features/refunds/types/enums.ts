// Mirrors backend/app/Features/Refunds/Enums/*.php — kept in sync by
// `npm run check:enums` (scripts/check-enum-sync.ts).
export type RefundStatus = 'pending' | 'approved' | 'rejected' | 'processing' | 'completed' | 'failed';

export type RefundReason = 'event_cancelled' | 'personal_circumstances' | 'duplicate_purchase' | 'other' | 'payment_issue' | 'policy_violation';

export type RefundMethod = 'original_payment_method' | 'store_credit' | 'alternative_payment_method';

export type AppealStatus = 'pending' | 'approved' | 'rejected';

// Runtime constants for components (the types above are compile-time only).
export const REFUND_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
} as const satisfies Record<string, RefundStatus>;

export const REFUND_REASON = {
  EVENT_CANCELLED: 'event_cancelled',
  PERSONAL_CIRCUMSTANCES: 'personal_circumstances',
  DUPLICATE_PURCHASE: 'duplicate_purchase',
  OTHER: 'other',
  PAYMENT_ISSUE: 'payment_issue',
  POLICY_VIOLATION: 'policy_violation',
} as const satisfies Record<string, RefundReason>;

export const REFUND_METHOD = {
  ORIGINAL_PAYMENT_METHOD: 'original_payment_method',
  STORE_CREDIT: 'store_credit',
  ALTERNATIVE_PAYMENT_METHOD: 'alternative_payment_method',
} as const satisfies Record<string, RefundMethod>;

export const APPEAL_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
} as const satisfies Record<string, AppealStatus>;
