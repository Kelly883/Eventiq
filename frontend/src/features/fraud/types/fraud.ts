/**
 * Canonical fraud vocabulary — the single source of truth for the admin
 * fraud dashboard, matching the backend contract exactly:
 *
 *   GET   /api/admin/fraud/alerts?search=&status=&risk_level=&page=&per_page=
 *   GET   /api/admin/fraud/alerts/{id}
 *   GET   /api/admin/fraud/stats
 *   PATCH /api/admin/fraud/alerts/{id}/review { action, note? }
 *
 * (The shared axios client in lib/api already ends its baseURL in /api,
 * so service code calls `/admin/fraud/...`.)
 */

export const FRAUD_ALERT_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'dismissed',
  'escalated',
  'auto_blocked',
] as const;

export type FraudAlertStatus = (typeof FRAUD_ALERT_STATUSES)[number];

export const FRAUD_RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;

export type FraudRiskLevel = (typeof FRAUD_RISK_LEVELS)[number];

export const FRAUD_REVIEW_ACTIONS = ['approve', 'reject', 'dismiss', 'escalate'] as const;

export type FraudReviewAction = (typeof FRAUD_REVIEW_ACTIONS)[number];

/** Statuses with no further review actions — the outcome is final. */
export const TERMINAL_FRAUD_STATUSES: readonly FraudAlertStatus[] = [
  'approved',
  'rejected',
  'dismissed',
  // NOT auto_blocked: backend REVIEWABLE_FROM includes it — approving an
  // auto-blocked alert is how an admin lifts the fraud hold on tickets.
];

export function isTerminalFraudStatus(status: string | null | undefined): boolean {
  return TERMINAL_FRAUD_STATUSES.includes(status as FraudAlertStatus);
}

/** Review actions offered for a status; terminal states get none. */
export function reviewActionsForStatus(
  status: string | null | undefined,
): readonly FraudReviewAction[] {
  if (status === 'pending' || status === 'auto_blocked') return FRAUD_REVIEW_ACTIONS;
  // An escalated alert still needs a decision, but re-escalating is a no-op.
  if (status === 'escalated') return ['approve', 'reject', 'dismiss'];
  return [];
}

export const FRAUD_STATUS_LABELS: Record<FraudAlertStatus, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  dismissed: 'Dismissed',
  escalated: 'Escalated',
  auto_blocked: 'Auto-blocked',
};

export const FRAUD_RISK_LABELS: Record<FraudRiskLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
};

/**
 * Action buttons are labelled by outcome, not by the raw API action:
 * bare "Approve"/"Reject" reads as approving the fraud flag itself.
 * Approve/dismiss clear the hold; reject/escalate sustain it
 * (backend FraudEvent::BLOCKING_STATUSES). API codes are unchanged.
 */
export const FRAUD_ACTION_LABELS: Record<FraudReviewAction, string> = {
  approve: 'Allow transaction',
  reject: 'Keep hold',
  dismiss: 'Dismiss alert',
  escalate: 'Escalate',
};

export const FRAUD_ACTION_DESCRIPTIONS: Record<FraudReviewAction, string> = {
  approve: 'Clears the fraud hold',
  reject: 'Transaction stays blocked',
  dismiss: 'Close without approving',
  escalate: 'Mark for further review',
};

/** Static Tailwind classes (literal strings so the JIT scanner emits them). */
export const FRAUD_STATUS_BADGE_CLASSES: Record<FraudAlertStatus, string> = {
  pending: 'bg-amber-100 text-amber-800 border-amber-200',
  approved: 'bg-green-100 text-green-800 border-green-200',
  rejected: 'bg-red-100 text-red-800 border-red-200',
  dismissed: 'bg-slate-100 text-slate-700 border-slate-200',
  escalated: 'bg-purple-100 text-purple-800 border-purple-200',
  auto_blocked: 'bg-rose-100 text-rose-800 border-rose-200',
};

export const FRAUD_RISK_BADGE_CLASSES: Record<FraudRiskLevel, string> = {
  low: 'bg-green-100 text-green-800 border-green-200',
  medium: 'bg-amber-100 text-amber-800 border-amber-200',
  high: 'bg-orange-100 text-orange-800 border-orange-200',
  critical: 'bg-red-100 text-red-800 border-red-200',
};

export function fraudStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown';
  return FRAUD_STATUS_LABELS[status as FraudAlertStatus] ?? status.replace(/_/g, ' ');
}

export function fraudRiskLabel(level: string | null | undefined): string {
  if (!level) return 'Unknown';
  return FRAUD_RISK_LABELS[level as FraudRiskLevel] ?? level.replace(/_/g, ' ');
}

/**
 * One risk factor. The backend may send plain strings or objects;
 * render defensively for both shapes.
 */
export type FraudFactor =
  | string
  | {
      code?: string | null;
      label?: string | null;
      points?: number | null;
    };

export interface FraudAlertUser {
  id: string | number;
  name?: string | null;
  email?: string | null;
}

export interface FraudAlertOrder {
  id: string | number;
  total?: number | string | null;
  currency?: string | null;
  status?: string | null;
  reference?: string | null;
}

export interface FraudAlert {
  id: string | number;
  status: FraudAlertStatus;
  risk_level: FraudRiskLevel;
  risk_score: number | string | null;
  factors?: FraudFactor[] | null;
  user?: FraudAlertUser | null;
  user_email?: string | null;
  order_id?: string | number | null;
  order?: FraudAlertOrder | null;
  amount?: number | string | null;
  currency?: string | null;
  gateway?: string | null;
  transaction_reference?: string | null;
  event_type?: string | null;
  created_at?: string | null;
  reviewed_by?: { id: string | number; name?: string | null } | null;
  reviewed_at?: string | null;
  review_note?: string | null;
  velocity_metrics?: Record<string, number | null> | null;
  detection_method?: string | null;
  ip_address?: string | null;
  device_fingerprint?: string | null;
  payment_method?: string | null;
  card_country?: string | null;
  billing_country?: string | null;
}

/** PRD 202 reason filter vocabulary (backend fraud_type values). */
export const FRAUD_REASONS = [
  'duplicate_ticket_attempt',
  'velocity_check_failed',
  'payment_pattern_suspicious',
  'device_fingerprint_mismatch',
  'geolocation_anomaly',
  'card_testing',
  'high_risk_payment_method',
  'duplicate_checkin',
  'invalid_qr',
  'manual_override',
] as const;
export type FraudReason = (typeof FRAUD_REASONS)[number];

export interface FraudStats {
  total_checks: number;
  pending: number;
  approved: number;
  rejected: number;
  dismissed: number;
  escalated: number;
  auto_blocked: number;
  flagged_rate: number;
  avg_risk_score: number;
  by_risk_level: Record<FraudRiskLevel, number>;
  flagged_last_24h?: number;
  blocked_orders?: number;
}

export interface FraudAlertFilters {
  search?: string;
  status?: FraudAlertStatus;
  risk_level?: FraudRiskLevel;
  start_date?: string;
  end_date?: string;
  gateway?: string;
  reason?: FraudReason;
  sort_by?: 'created_at' | 'amount' | 'risk_score';
  sort_order?: 'asc' | 'desc';
}

export interface FraudPaginationMeta {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
}

export interface FraudAlertListResponse {
  data: FraudAlert[];
  meta: FraudPaginationMeta;
}

/**
 * Step 94: full FraudEvent record as serialized by
 * FraudEventResource (camelCase). Statuses/risk levels are the
 * canonical backend vocabularies above (legacy stored values
 * flagged/reviewed/confirmed_fraud are canonicalized server-side);
 * riskScore is a float, JSON columns arrive as objects/arrays or null.
 */
export type RiskLevel = FraudRiskLevel;

export type FraudEventStatus = FraudAlertStatus;

export type EventType =
  | 'checkout_risk_check'
  | 'duplicate_ticket_attempt'
  | 'velocity_check_failed'
  | 'payment_pattern_suspicious'
  | 'device_fingerprint_mismatch'
  | 'geolocation_anomaly'
  | 'card_testing'
  | 'high_risk_payment_method'
  | 'duplicate_checkin'
  | 'invalid_qr'
  | 'manual_override'
  | (string & {});

export type DetectionMethod = 'rule_based' | 'qr_validation' | 'manual' | (string & {});

/** Boolean factor flags (brief shape; stored factors are FraudFactor[]). */
export interface FraudFactors {
  duplicateTicketDetected?: boolean;
  velocityCheckFailed?: boolean;
  paymentPatternSuspicious?: boolean;
  deviceFingerprintMismatch?: boolean;
  geolocationAnomaly?: boolean;
  cardTestingPattern?: boolean;
  highRiskPaymentMethod?: boolean;
}

export interface PaymentDetails {
  cardLast4?: string | null;
  issuer?: string | null;
  country?: string | null;
  cardFingerprint?: string | null;
}

export interface VelocityMetrics {
  ordersIn24h?: number | null;
  totalSpendIn24h?: number | null;
  averageOrderValue?: number | null;
  ordersInLastHour?: number | null;
}

export interface DeviceInfo {
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceFingerprint?: string | null;
  country?: string | null;
  city?: string | null;
}

export interface DuplicateTicketInfo {
  matchingTicketIds?: string[];
  matchingQRCodes?: string[];
  matchingEventIds?: string[];
}

/**
 * Every field FraudEventResource serializes (63 keys, same order).
 * Datetimes arrive as ISO strings; decimal money/score fields are
 * cast to float server-side; JSON columns are objects/arrays or null.
 */
export interface FraudEvent {
  id: string;
  orderId: string | null;
  userId: string | null;
  userEmail: string | null;
  ticketId: string | null;
  eventId: string | number | null;
  eventType: EventType | null;
  riskScore: number;
  riskLevel: RiskLevel | null;
  detectionMethod: DetectionMethod | null;
  fraudFactors: FraudFactor[] | null;
  paymentDetails: PaymentDetails | null;
  velocityMetrics: VelocityMetrics | null;
  deviceInfo: DeviceInfo | null;
  duplicateTicketInfo: DuplicateTicketInfo | null;
  detectedAt: string | null;
  firstCheckInAt: string | null;
  firstCheckInBy: string | null;
  secondCheckInAt: string | null;
  secondCheckInBy: string | null;
  status: FraudEventStatus;
  reviewedBy: string | null;
  reviewNotes: string | null;
  reviewedAt: string | null;
  notes: string | null;
  sessionId: string | null;
  ipAddress: string | null;
  cardFingerprint: string | null;
  amount: number | null;
  currency: string | null;
  gatewayResponseCode: string | null;
  automatedActionTaken: string | null;
  source: string | null;
  paymentIntentId: string | null;
  chargebackFlag: boolean;
  authenticationMethod: string | null;
  cardCountry: string | null;
  deviceFingerprint: string | null;
  paymentMethod: string | null;
  paymentGateway: string | null;
  userOrdersLast24h: number | null;
  userSpendLast24h: number | null;
  userAgent: string | null;
  referrer: string | null;
  promoCode: string | null;
  escalatedTo: string | null;
  escalatedAt: string | null;
  resolution: string | null;
  evidenceSnapshot: Record<string, unknown> | unknown[] | null;
  isArchived: boolean;
  archivedAt: string | null;
  orderTotal: number | null;
  ticketQuantity: number | null;
  billingCountry: string | null;
  billingZip: string | null;
  shippingBillingMatch: boolean;
  orderStatus: string | null;
  deviceType: string | null;
  proxyVpnDetected: boolean;
  ipReputationScore: number | null;
  accountAgeDays: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}
