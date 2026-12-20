import { formatCurrency } from '@/lib/currencyUtils';
import type { DetectionMethod, EventType, RiskLevel } from '../types/fraud';

/** Amounts arrive as number|string|null depending on the column type. */
export function formatFraudAmount(
  amount: number | string | null | undefined,
  currency: string | null | undefined,
): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  const value = Number(amount);
  if (!Number.isFinite(value)) return '—';
  return formatCurrency(value, currency || 'NGN');
}

export function formatFraudDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRiskScore(score: number | string | null | undefined): string {
  if (score === null || score === undefined || score === '') return '—';
  const value = Number(score);
  if (!Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** flagged_rate may be a 0–1 fraction or a 0–100 percentage; show %. */
export function formatFlaggedRate(rate: number | string | null | undefined): string {
  const value = Number(rate ?? 0);
  if (!Number.isFinite(value)) return '0%';
  const percent = value > 0 && value <= 1 ? value * 100 : value;
  return `${percent.toFixed(percent % 1 === 0 ? 0 : 1)}%`;
}

export { formatCurrency } from '@/lib/currencyUtils';

/** Tailwind text-color class for a risk level (critical = darkest red). */
export function getRiskLevelColor(level: RiskLevel | string | null | undefined): string {
  switch (level) {
    case 'low':
      return 'text-green-600';
    case 'medium':
      return 'text-amber-600';
    case 'high':
      return 'text-orange-600';
    case 'critical':
      return 'text-red-600';
    default:
      return 'text-gray-600';
  }
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  checkout_risk_check: 'Checkout Risk Check',
  duplicate_ticket_attempt: 'Duplicate Ticket Attempt',
  velocity_check_failed: 'Velocity Check Failed',
  payment_pattern_suspicious: 'Suspicious Payment Pattern',
  device_fingerprint_mismatch: 'Device Fingerprint Mismatch',
  geolocation_anomaly: 'Geolocation Anomaly',
  card_testing: 'Card Testing',
  high_risk_payment_method: 'High Risk Payment Method',
  duplicate_checkin: 'Duplicate Check-in',
  invalid_qr: 'Invalid QR Code',
  manual_override: 'Manual Override',
};

export function getEventTypeLabel(type: EventType | null | undefined): string {
  if (!type) return 'Unknown';
  return EVENT_TYPE_LABELS[type] ?? type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const DETECTION_METHOD_LABELS: Record<string, string> = {
  rule_based: 'Rule-based',
  qr_validation: 'QR Validation',
  manual: 'Manual Review',
};

export function getDetectionMethodLabel(method: DetectionMethod | null | undefined): string {
  if (!method) return 'Unknown';
  return (
    DETECTION_METHOD_LABELS[method] ??
    method.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  );
}
