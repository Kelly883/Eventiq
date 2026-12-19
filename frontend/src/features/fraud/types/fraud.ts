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
  'auto_blocked',
];

export function isTerminalFraudStatus(status: string | null | undefined): boolean {
  return TERMINAL_FRAUD_STATUSES.includes(status as FraudAlertStatus);
}

/** Review actions offered for a status; terminal states get none. */
export function reviewActionsForStatus(
  status: string | null | undefined,
): readonly FraudReviewAction[] {
  if (status === 'pending') return FRAUD_REVIEW_ACTIONS;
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

export const FRAUD_ACTION_LABELS: Record<FraudReviewAction, string> = {
  approve: 'Approve',
  reject: 'Reject',
  dismiss: 'Dismiss',
  escalate: 'Escalate',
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
}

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
}

export interface FraudAlertFilters {
  search?: string;
  status?: FraudAlertStatus;
  risk_level?: FraudRiskLevel;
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
