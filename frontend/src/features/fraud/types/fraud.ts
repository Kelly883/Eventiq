export type FraudRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type FraudAlertStatus = 'pending' | 'reviewed' | 'resolved' | 'dismissed' | 'escalated';

export interface FraudAlert {
  id: string | number;
  user_id?: string | number;
  order_id?: string | number;
  event_type: EventType;
  risk_level: FraudRiskLevel;
  status: FraudAlertStatus;
  risk_score: number;
  description?: string;
  metadata?: Record<string, unknown>;
  assignee_id?: string | number;
  reviewed_at?: string;
  resolved_at?: string;
  created_at: string;
  updated_at: string;
}

export interface FraudCheckRequest {
  user_id: string | number;
  order_id?: string | number;
  event_id?: string | number;
  ip_address?: string;
  user_agent?: string;
  email?: string;
  phone?: string;
  billing_address?: FraudAddress;
  payment_method?: {
    brand?: string;
    last4?: string;
    fingerprint?: string;
  };
  order_amount?: number;
  ticket_quantity?: number;
}

export interface FraudCheckResult {
  passed: boolean;
  risk_level: FraudRiskLevel;
  risk_score: number;
  triggered_rules: FraudRuleResult[];
  alert_id?: string | number;
  requires_manual_review: boolean;
}

export interface FraudRuleResult {
  rule_code: string;
  rule_name: string;
  description: string;
  risk_score_contribution: number;
  triggered: boolean;
  metadata?: Record<string, unknown>;
}

export interface FraudAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  country?: string;
}

export interface FraudTransactionReview {
  alert_id: string | number;
  decision: 'approve' | 'reject' | 'flag' | 'escalate';
  notes?: string;
  reviewer_id: string | number;
}

export interface FraudDashboardStats {
  total_alerts_today: number;
  pending_review: number;
  critical_alerts: number;
  resolved_today: number;
  avg_risk_score: number;
  fraud_prevention_rate: number;
  flagged_revenue: number;
}

export interface FraudAlertFilters {
  status?: FraudAlertStatus[];
  /** Single-select in FilterBar; emitted as one level, undefined for "All". */
  risk_level?: FraudRiskLevel;
  payment_method?: string;
  event_type?: EventType[];
  date_from?: string;
  date_to?: string;
  user_id?: string | number;
  order_id?: string | number;
  assignee_id?: string | number;
  search?: string;
}

export type RiskLevel = 'low' | 'medium' | 'high';

export type EventType =
  | 'duplicate_ticket_attempt'
  | 'velocity_check_failed'
  | 'payment_pattern_suspicious'
  | 'device_fingerprint_mismatch'
  | 'geolocation_anomaly'
  | 'card_testing'
  | 'high_risk_payment_method'
  | 'duplicate_checkin'
  | 'invalid_qr'
  | 'manual_override';

export type DetectionMethod =
  | 'sift_science'
  | 'stripe_radar'
  | 'duplicate_detection'
  | 'velocity_check'
  | 'rule_based'
  | 'qr_validation'
  | 'manual_review';

export type FraudEventStatus = 'flagged' | 'reviewed' | 'approved' | 'rejected' | 'auto_blocked';

export interface FraudFactors {
  readonly duplicateTicketDetected: boolean;
  readonly velocityCheckFailed: boolean;
  readonly paymentPatternSuspicious: boolean;
  readonly deviceFingerprintMismatch: boolean;
  readonly geolocationAnomaly: boolean;
  readonly cardTestingPattern: boolean;
  readonly highRiskPaymentMethod: boolean;
  readonly duplicateCheckin?: boolean;
  readonly invalidQr?: boolean;
  readonly manualOverride?: boolean;
}

/** Row shape consumed by FraudTransactionTable. */
export interface FraudTransaction {
  id: string;
  amount: number;
  timestamp?: string;
  riskScore?: number;
  reason?: string;
  status?: string;
}

export interface PaymentMethodVelocity {
  readonly usersOnSameCard: number;
  readonly totalSpendOnCard: number;
}

export interface PaymentDetails {
  readonly cardLast4: string;
  readonly issuer: string;
  readonly country: string;
  readonly cardFingerprint: string;
}

export interface VelocityMetrics {
  readonly ordersIn24h: number;
  readonly totalSpendIn24h: number;
  readonly averageOrderValue: number;
  readonly ordersInLastHour: number;
}

export interface DeviceInfo {
  readonly ipAddress: string;
  readonly userAgent: string;
  readonly deviceFingerprint: string;
  readonly country: string;
  readonly city: string;
}

export interface DuplicateTicketInfo {
  readonly matchingTicketIds: string[];
  readonly matchingQRCodes: string[];
  readonly matchingEventIds: string[];
}

export interface FraudEvent {
  readonly id: string;
  readonly orderId: string | null;
  readonly userId: string;
  readonly userEmail: string | null;
  readonly ticketId: string | null;
  readonly eventId: string | null;
  readonly eventType: EventType;
  readonly riskScore: number;
  readonly riskLevel: RiskLevel;
  readonly detectionMethod: DetectionMethod;
  readonly fraudFactors: FraudFactors | null;
  readonly paymentDetails: PaymentDetails | null;
  readonly velocityMetrics: VelocityMetrics | null;
  readonly deviceInfo: DeviceInfo | null;
  readonly duplicateTicketInfo: DuplicateTicketInfo | null;
  readonly detectedAt: string | null;
  readonly firstCheckInAt: string | null;
  readonly firstCheckInBy: string | null;
  readonly secondCheckInAt: string | null;
  readonly secondCheckInBy: string | null;
  readonly status: FraudEventStatus;
  readonly reviewedBy: string | null;
  readonly reviewNotes: string | null;
  readonly reviewedAt: string | null;
  readonly notes: string | null;
  readonly sessionId: string | null;
  readonly ipAddress: string | null;
  readonly cardFingerprint: string | null;
  readonly amount: number | null;
  readonly currency: string | null;
  readonly gatewayResponseCode: string | null;
  readonly automatedActionTaken: string | null;
  readonly source: string | null;
  readonly paymentIntentId: string | null;
  readonly chargebackFlag: boolean;
  readonly authenticationMethod: string | null;
  readonly cardCountry: string | null;
  readonly deviceFingerprint: string | null;
  readonly paymentMethod: string | null;
  readonly paymentGateway: string | null;
  readonly userOrdersLast24h: number | null;
  readonly userSpendLast24h: number | null;
  readonly userAgent: string | null;
  readonly referrer: string | null;
  readonly promoCode: string | null;
  readonly escalatedTo: string | null;
  readonly escalatedAt: string | null;
  readonly resolution: string | null;
  readonly evidenceSnapshot: Record<string, unknown> | null;
  readonly isArchived: boolean;
  readonly archivedAt: string | null;
  readonly orderTotal: number | null;
  readonly ticketQuantity: number | null;
  readonly billingCountry: string | null;
  readonly billingZip: string | null;
  readonly shippingBillingMatch: boolean | null;
  readonly orderStatus: string | null;
  readonly deviceType: string | null;
  readonly proxyVpnDetected: boolean | null;
  readonly ipReputationScore: number | null;
  readonly accountAgeDays: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}
